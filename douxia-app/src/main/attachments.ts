/**
 * Attachment import + local media serving — TODO-001.
 *
 * Owns two responsibilities for `message_attachments`:
 *
 * 1. **Materialization** — turns attachment candidates produced by a capture
 *    path into persisted rows: `data:` URIs are decoded, `http(s)` URLs are
 *    downloaded into the attachments dir (content-addressed by URL hash, so a
 *    re-import/re-capture reuses the file instead of downloading again), and
 *    anything that cannot be fetched is **demoted back to `source='link'`** so
 *    the URL is never lost. Link-type candidates are left untouched — they are
 *    rendered from the URL and never downloaded.
 *
 *    Safety rails (all covered by tests/db-test-runner.cjs):
 *    - **cookies are host-scoped**: the vendor session is attached only when
 *      the download host is the vendor origin or its subdomain — a chat-supplied
 *      third-party URL never receives it (Node's fetch also strips `Cookie` on
 *      redirect, verified empirically), 
 *    - **private/loopback hosts are refused** (a chat must not make the main
 *      process call into the user's LAN/localhost),
 *    - **FS errors demote, never abort**: a full/read-only disk keeps the
 *      capture alive with link-type rows instead of dropping the messages,
 *    - **concurrent runs are safe**: unique temp names + atomic rename, and
 *      candidates are grouped by target file so one URL downloads once.
 *
 * 2. **Serving** — registers the `douxia-media://` scheme (before app ready)
 *    and serves the imported files to the renderer, so local attachments render
 *    in both dev (http://localhost page) and prod (file:// page) without
 *    hitting `file://` subresource restrictions. Only files directly inside
 *    the attachments dir are served (basename-only, traversal rejected).
 *    The scheme is deliberately NOT CORS-enabled: vendor web pages can embed
 *    it in `<img>`/`<video>` but cannot `fetch()` local bytes cross-origin.
 *
 * Trace logging follows the existing logger (no new channel): entry/exit
 * summary at INFO, per-download external-call records at DEBUG with
 * `duration_ms` + status, failures at WARN. URLs are logged without their
 * query string (signed tokens) and `data:` payloads are never logged.
 */
import { app, protocol } from 'electron'
import { createHash } from 'crypto'
import { promises as fsp } from 'fs'
import { join, dirname, extname } from 'path'
import * as L from '../shared/logger'
import { attachmentsDir } from './paths'
import {
  ATTACHMENT_HOST,
  ATTACHMENT_SCHEME,
  parseByteRange,
  resolveAttachmentType,
  type AttachmentCandidate,
  type AttachmentType
} from '../shared/message-attachments'

// Scheme privileges must be registered before the app is ready. This module is
// imported by `index.ts` at startup (before ready); test harnesses import it
// after ready, where registration is a no-op — they never render a window.
try {
  if (!app.isReady()) {
    protocol.registerSchemesAsPrivileged([
      {
        scheme: ATTACHMENT_SCHEME,
        privileges: { standard: true, secure: true, supportFetchAPI: true, stream: true }
      }
    ])
  }
} catch (err) {
  L.clogWarn('attachments', '[attachments] registerSchemesAsPrivileged failed:', err)
}

const MIME_BY_EXT: Record<string, string> = {
  png: 'image/png',
  jpg: 'image/jpeg',
  jpeg: 'image/jpeg',
  gif: 'image/gif',
  webp: 'image/webp',
  bmp: 'image/bmp',
  avif: 'image/avif',
  ico: 'image/x-icon',
  svg: 'image/svg+xml',
  mp4: 'video/mp4',
  webm: 'video/webm',
  mov: 'video/quicktime',
  m4v: 'video/x-m4v',
  ogv: 'video/ogg',
  avi: 'video/x-msvideo',
  mkv: 'video/x-matroska'
}

const EXT_BY_MIME: Record<string, string> = {
  'image/png': 'png',
  'image/jpeg': 'jpg',
  'image/gif': 'gif',
  'image/webp': 'webp',
  'image/bmp': 'bmp',
  'image/avif': 'avif',
  'image/x-icon': 'ico',
  'image/svg+xml': 'svg',
  'video/mp4': 'mp4',
  'video/webm': 'webm',
  'video/quicktime': 'mov',
  'video/x-m4v': 'm4v',
  'video/ogg': 'ogv',
  'video/x-msvideo': 'avi',
  'video/x-matroska': 'mkv'
}

const DEFAULT_UA =
  'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
const DEFAULT_TIMEOUT_MS = 15000
const DEFAULT_MAX_BYTES = 50 * 1024 * 1024
const DEFAULT_CONCURRENCY = 6
/** A capture must never stall on a dead media host: bound the whole batch. */
const BATCH_TIMEOUT_MS = 60000

export interface MaterializeOptions {
  /** Sent as `Referer` — some CDNs reject downloads without one. */
  referer?: string
  /** Resolved lazily, only when an HTTP download is actually attempted. */
  resolveCookie?: () => Promise<string | undefined>
  /**
   * Vendor origin the cookies belong to (e.g. `https://www.doubao.com`).
   * Cookies are attached ONLY to this host or its subdomains — never to a
   * third-party URL found in a chat. Omit to send no cookies at all.
   */
  cookieOrigin?: string
  /** Target directory; defaults to the app attachments dir (tests override). */
  dir?: string
  /** Test hook: allow loopback/private hosts (production never sets this). */
  allowPrivateHosts?: boolean
  timeoutMs?: number
  maxBytes?: number
  /** Parallel downloads per call. */
  concurrency?: number
}

export interface MaterializeResult {
  /** Attachment candidates seen across all messages. */
  candidates: number
  /** Ended up `source='local'` with bytes on disk. */
  local: number
  /** Ended up `source='link'` (never downloaded, or demoted after a failure). */
  link: number
  /** Local files actually written this call (local = downloaded + reused). */
  downloaded: number
  /** Local attachments whose file already existed (re-import, auto-capture). */
  reused: number
  /** Local candidates demoted to link because the bytes could not be fetched. */
  failed: number
}

/** Log-safe URL: origin + path only (query may carry signed tokens); data: URIs are never logged. */
function logUrl(url: string): string {
  if (url.startsWith('data:')) {
    const mime = /^data:([^;,]*)/i.exec(url)
    return `data:${mime?.[1] || '?'}(<${url.length} chars>)`
  }
  try {
    const u = new URL(url)
    return `${u.origin}${u.pathname}`
  } catch {
    return '(invalid-url)'
  }
}

function safeHost(url: string): string {
  try {
    return new URL(url).host
  } catch {
    return ''
  }
}

function safePath(url: string): string {
  try {
    return new URL(url).pathname
  } catch {
    return ''
  }
}

/** The host a vendor origin's cookies belong to (`www.` stripped). */
export function cookieOriginHost(originUrl: string): string {
  try {
    return new URL(originUrl).hostname.toLowerCase().replace(/^www\./, '')
  } catch {
    return ''
  }
}

/** True when `host` is `domain` itself or a subdomain of it. */
function hostWithin(host: string, domain: string): boolean {
  const h = host.toLowerCase().replace(/\.$/, '')
  const d = domain.toLowerCase().replace(/^\./, '').replace(/\.$/, '')
  if (!h || !d) return false
  return h === d || h.endsWith('.' + d)
}

/** Refuse loopback / RFC1918 / link-local targets (SSRF-shaped chat URLs). */
function isPrivateHost(url: URL): boolean {
  const h = url.hostname.toLowerCase().replace(/^\[|\]$/g, '')
  if (h === 'localhost' || h.endsWith('.localhost') || h === '::1') return true
  const m = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/.exec(h)
  if (!m) return false
  const a = Number(m[1])
  const b = Number(m[2])
  if (a === 127 || a === 10 || a === 0) return true
  if (a === 172 && b >= 16 && b <= 31) return true
  if (a === 192 && b === 168) return true
  if (a === 169 && b === 254) return true
  return false
}

function extFromUrl(url: string): string | null {
  if (url.startsWith('data:')) return null
  try {
    const ext = extname(new URL(url).pathname).replace('.', '').toLowerCase()
    return ext && MIME_BY_EXT[ext] ? ext : null
  } catch {
    return null
  }
}

function extFromDataMime(url: string): string | null {
  if (!url.startsWith('data:')) return null
  const mime = (/^data:([^;,]*)/i.exec(url)?.[1] || '').toLowerCase()
  return EXT_BY_MIME[mime] || null
}

/**
 * Content-addressed file name, derived from the URL **only** — never from the
 * response — so a re-import reuses the exact same file (idempotent, no
 * re-download) and two attachments can never collide. The full URL (including
 * query) is hashed on purpose: a CDN path can serve different bytes per query
 * (`?w=200` resize variants), and serving the wrong image is worse than a
 * duplicate download when a signature parameter rotates.
 *
 * Extension: URL path ext → data-URI mime ext → type default. When an ext-less
 * URL is downloaded, the response content-type is still validated (an HTML
 * login page is rejected) and the bytes are served with the extension-derived
 * MIME; Chromium sniffs images regardless, and ext-less video URLs are rare.
 */
function attachmentFileName(url: string, type: AttachmentType): string {
  const hash = createHash('sha1').update(url).digest('hex')
  const ext = extFromUrl(url) || extFromDataMime(url) || (type === 'image' ? 'png' : 'mp4')
  return `${hash}.${ext}`
}

function decodeDataUrl(url: string): Buffer | null {
  const m = /^data:([^;,]*)?(;base64)?,(.*)$/s.exec(url)
  if (!m) return null
  try {
    if (m[2]) return Buffer.from(m[3] || '', 'base64')
    // Percent-encoded payload: decodeURIComponent yields one char per original
    // byte, so latin1 maps it back to the exact bytes.
    return Buffer.from(decodeURIComponent(m[3] || ''), 'latin1')
  } catch {
    return null
  }
}

/** Reject obvious non-media responses (login pages / JSON errors served as 200). */
function isPlausibleMedia(contentType: string, url: string): boolean {
  const ct = (contentType || '').toLowerCase()
  if (ct.startsWith('image/') || ct.startsWith('video/') || ct.includes('octet-stream')) return true
  if (ct.startsWith('text/html') || ct.startsWith('application/json') || ct.startsWith('text/')) {
    return false
  }
  // Unknown/absent content type: trust a media URL extension.
  return resolveAttachmentType(url, null) !== null
}

interface DownloadOutcome {
  ok: boolean
  reason?: string
  buf?: Buffer
  contentType?: string
  status?: number
  durationMs: number
}

/**
 * Read a response body with a hard byte cap. Returns null once the cap is
 * exceeded (the stream is cancelled) so a response without `content-length`
 * cannot balloon main-process memory.
 */
async function readCapped(resp: Response, maxBytes: number): Promise<Buffer | null> {
  const reader = resp.body?.getReader()
  if (!reader) return Buffer.alloc(0)
  const chunks: Uint8Array[] = []
  let total = 0
  for (;;) {
    const { done, value } = await reader.read()
    if (done) break
    if (!value) continue
    total += value.byteLength
    if (total > maxBytes) {
      await reader.cancel().catch(() => undefined)
      return null
    }
    chunks.push(value)
  }
  return Buffer.concat(chunks, total)
}

async function downloadHttp(
  url: string,
  opts: {
    referer?: string
    cookie?: string
    allowPrivateHosts?: boolean
    timeoutMs: number
    maxBytes: number
  }
): Promise<DownloadOutcome> {
  const started = Date.now()
  let parsed: URL | null = null
  try {
    parsed = new URL(url)
  } catch {
    return { ok: false, reason: 'invalid_url', durationMs: 0 }
  }
  if (!opts.allowPrivateHosts && isPrivateHost(parsed)) {
    return { ok: false, reason: 'private_host', durationMs: 0 }
  }

  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), opts.timeoutMs)
  try {
    const headers: Record<string, string> = {
      'User-Agent': DEFAULT_UA,
      Accept: 'image/*,video/*,*/*;q=0.8'
    }
    if (opts.referer) headers.Referer = opts.referer
    if (opts.cookie) headers.Cookie = opts.cookie

    // Cookie scope + redirect: the Cookie header is attached only by the
    // caller for a host within `cookieOrigin`; Node's fetch strips it when
    // following a redirect to another host (verified empirically).
    const resp = await fetch(url, { headers, signal: controller.signal, redirect: 'follow' })
    const contentType = resp.headers.get('content-type') || ''
    if (!resp.ok) {
      return { ok: false, reason: `http_${resp.status}`, status: resp.status, durationMs: Date.now() - started }
    }
    const declared = Number(resp.headers.get('content-length') || '0')
    if (declared && declared > opts.maxBytes) {
      return { ok: false, reason: 'too_large', status: resp.status, durationMs: Date.now() - started }
    }
    const buf = await readCapped(resp, opts.maxBytes)
    if (buf === null) {
      return { ok: false, reason: 'too_large', status: resp.status, durationMs: Date.now() - started }
    }
    if (!isPlausibleMedia(contentType, url)) {
      return {
        ok: false,
        reason: `content_type:${contentType || 'none'}`,
        status: resp.status,
        durationMs: Date.now() - started
      }
    }
    return { ok: true, buf, contentType, status: resp.status, durationMs: Date.now() - started }
  } catch (err: any) {
    const reason = err?.name === 'AbortError' ? `timeout_${opts.timeoutMs}ms` : `network:${err?.message || err}`
    return { ok: false, reason, durationMs: Date.now() - started }
  } finally {
    clearTimeout(timer)
  }
}

// Unique temp suffix per write: two concurrent materialize runs for the same
// URL can never interleave inside one partial file (atomic rename publishes).
let writeSeq = 0

/**
 * Persist every `source='local'` candidate of `messages` (setting `local_path`,
 * demoting to `source='link'` on failure). Link-type candidates are counted and
 * left untouched. No-op — and no log lines — when there is nothing to import.
 * Never throws: a failure of the filesystem or the network keeps the capture
 * alive with link-type rows.
 */
export async function materializeAttachments(
  messages: { attachments?: AttachmentCandidate[] }[],
  opts: MaterializeOptions = {}
): Promise<MaterializeResult> {
  const result: MaterializeResult = {
    candidates: 0,
    local: 0,
    link: 0,
    downloaded: 0,
    reused: 0,
    failed: 0
  }

  const locals: AttachmentCandidate[] = []
  for (const msg of messages) {
    for (const cand of msg.attachments || []) {
      result.candidates++
      if (cand.source === 'local') locals.push(cand)
      else result.link++
    }
  }
  if (result.candidates === 0) return result

  L.clog(
    'attachments',
    `[attachments] materialize: ${result.candidates} candidate(s), ${locals.length} to import`
  )

  const dir = opts.dir || attachmentsDir()
  try {
    await fsp.mkdir(dir, { recursive: true })
  } catch (err) {
    // A broken attachments dir must never cost the caller its messages.
    L.clogWarn('attachments', '[attachments] attachments dir unavailable, keeping links:', err)
    for (const cand of locals) {
      cand.source = 'link'
      cand.local_path = null
      result.failed++
    }
    logSummary(result)
    return result
  }

  // One cookie resolution per batch, shared across parallel downloads.
  const cookieHost = opts.cookieOrigin ? cookieOriginHost(opts.cookieOrigin) : ''
  let cookiePromise: Promise<string | undefined> | null = null
  const getCookie = async (targetUrl: string): Promise<string | undefined> => {
    if (!cookieHost || !opts.resolveCookie) return undefined
    let host = ''
    try {
      host = new URL(targetUrl).hostname
    } catch {
      return undefined
    }
    // Host scoping: a third-party URL found in a chat never gets the session.
    if (!hostWithin(host, cookieHost)) return undefined
    if (!cookiePromise) {
      cookiePromise = opts.resolveCookie().catch((err) => {
        L.clogWarn('attachments', '[attachments] cookie resolve failed (continuing without):', err)
        return undefined
      })
    }
    return cookiePromise
  }

  // Group by target file: the same URL in several messages downloads once.
  const groups = new Map<string, AttachmentCandidate[]>()
  for (const cand of locals) {
    const target = join(dir, attachmentFileName(cand.url, cand.type))
    const list = groups.get(target)
    if (list) list.push(cand)
    else groups.set(target, [cand])
  }

  const demote = (list: AttachmentCandidate[], reason: string, url: string): void => {
    for (const cand of list) {
      cand.source = 'link'
      cand.local_path = null
      result.failed++
    }
    L.clogWarn('attachments', `[attachments] import failed, kept as link: ${logUrl(url)} reason=${reason}`)
  }

  const processGroup = async (target: string, list: AttachmentCandidate[]): Promise<void> => {
    const url = list[0].url
    try {
      const existing = await fsp.stat(target).catch(() => null)
      if (existing && existing.size > 0) {
        for (const cand of list) {
          cand.local_path = target
          result.local++
          result.reused++
        }
        return
      }

      let buf: Buffer | null = null
      let reason = ''
      if (url.startsWith('data:')) {
        buf = decodeDataUrl(url)
        if (!buf) reason = 'data_url_decode_failed'
      } else {
        const outcome = await downloadHttp(url, {
          referer: opts.referer,
          cookie: await getCookie(url),
          allowPrivateHosts: opts.allowPrivateHosts,
          timeoutMs: opts.timeoutMs ?? DEFAULT_TIMEOUT_MS,
          maxBytes: opts.maxBytes ?? DEFAULT_MAX_BYTES
        })
        // External-dependency record: url host/path (no signed query), status, timing.
        L.debug('attachments', 'attachment.fetch', {
          url_host: safeHost(url),
          url_path: safePath(url),
          status: outcome.status ?? null,
          duration_ms: outcome.durationMs,
          bytes: outcome.buf?.length ?? 0,
          result: outcome.ok ? 'ok' : `failed:${outcome.reason}`
        })
        if (outcome.ok) buf = outcome.buf!
        else reason = outcome.reason || 'download_failed'
      }

      if (!buf || reason) {
        demote(list, reason, url)
        return
      }

      const partPath = `${target}.${process.pid}-${Date.now()}-${(writeSeq++).toString(36)}.part`
      await fsp.writeFile(partPath, buf)
      await fsp.rename(partPath, target)
      for (const cand of list) {
        cand.local_path = target
        result.local++
        result.downloaded++
      }
    } catch (err: any) {
      // FS trouble (disk full, permissions, races) must degrade to a link,
      // never abort the caller's capture/import.
      demote(list, `fs:${err?.code || err?.message || err}`, url)
    }
  }

  const entries = Array.from(groups.entries())
  const limit = Math.max(1, Math.min(opts.concurrency ?? DEFAULT_CONCURRENCY, entries.length))
  let next = 0
  const deadline = Date.now() + BATCH_TIMEOUT_MS
  const worker = async (): Promise<void> => {
    while (next < entries.length) {
      if (Date.now() > deadline) {
        // Never stall a capture on a pathological batch — remaining candidates
        // keep their URL as a link instead.
        while (next < entries.length) {
          const [target, list] = entries[next++]
          demote(list, 'batch_timeout', list[0]?.url || target)
        }
        return
      }
      const [target, list] = entries[next++]
      await processGroup(target, list)
    }
  }
  await Promise.all(Array.from({ length: limit }, () => worker()))

  logSummary(result)
  return result
}

function logSummary(result: MaterializeResult): void {
  L.clog(
    'attachments',
    `[attachments] materialize done: local=${result.local} (downloaded=${result.downloaded} reused=${result.reused}) link=${result.link} failed=${result.failed}`
  )
}

/** Map a byte range (`bytes=a-b` / `bytes=a-` / `bytes=-n`) onto an inclusive [start, end]. */
async function serveAttachmentFile(filePath: string, request: Request): Promise<Response> {
  const stat = await fsp.stat(filePath).catch(() => null)
  if (!stat || !stat.isFile()) return new Response('Not Found', { status: 404 })

  const ext = extname(filePath).replace('.', '').toLowerCase()
  const mime = MIME_BY_EXT[ext] || 'application/octet-stream'
  const rangeHeader = request.headers.get('range')
  const range = rangeHeader ? parseByteRange(rangeHeader, stat.size) : null

  if (range) {
    // Positional read — fs.promises.readFile has no byte-range options.
    const length = range.end - range.start + 1
    const handle = await fsp.open(filePath, 'r')
    try {
      const buf = Buffer.alloc(length)
      const { bytesRead } = await handle.read(buf, 0, length, range.start)
      const chunk = buf.subarray(0, bytesRead)
      return new Response(chunk, {
        status: 206,
        headers: {
          'Content-Type': mime,
          'Content-Length': String(chunk.length),
          'Content-Range': `bytes ${range.start}-${range.end}/${stat.size}`,
          'Accept-Ranges': 'bytes'
        }
      })
    } finally {
      await handle.close()
    }
  }

  const buf = await fsp.readFile(filePath)
  return new Response(buf, {
    status: 200,
    headers: {
      'Content-Type': mime,
      'Content-Length': String(buf.length),
      'Accept-Ranges': 'bytes'
    }
  })
}

/**
 * Serve `<scheme>://attachments/<basename>` from the attachments dir.
 * Called once after app ready (index.ts); a second call is a no-op.
 */
export function registerAttachmentProtocolHandler(): void {
  try {
    protocol.handle(ATTACHMENT_SCHEME, async (request) => {
      try {
        const url = new URL(request.url)
        if (url.host !== ATTACHMENT_HOST) return new Response('Not Found', { status: 404 })
        const name = decodeURIComponent(url.pathname.replace(/^\//, ''))
        // Flat namespace: any separator (incl. traversal attempts) is rejected,
        // and the resolved path must still sit inside the attachments dir.
        if (!name || name.includes('/') || name.includes('\\') || name.includes('\0')) {
          return new Response('Not Found', { status: 404 })
        }
        const dir = attachmentsDir()
        const filePath = join(dir, name)
        // Belt and braces: with the separator check above the join can only
        // ever produce <dir>/<name>, but verify the resolved parent anyway.
        if (dirname(filePath) !== dir) {
          return new Response('Not Found', { status: 404 })
        }
        return await serveAttachmentFile(filePath, request)
      } catch (err) {
        L.clogError('attachments', '[attachments] protocol handler error:', err)
        return new Response('Internal Error', { status: 500 })
      }
    })
  } catch (err) {
    // Already registered, or the scheme was not privileged in this harness.
    L.clogWarn('attachments', '[attachments] protocol.handle registration skipped:', err)
  }
}
