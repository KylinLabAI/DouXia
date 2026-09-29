/**
 * Message attachment extraction & classification — TODO-001.
 *
 * AI-chat messages carry image/video media in two shapes:
 *  - a **link** that merely appears in the conversation (kept as a link, never
 *    downloaded — the renderer renders it directly from the URL), and
 *  - a **real attachment** (uploaded asset / data URI) whose bytes are imported
 *    locally so the conversation stays complete offline.
 *
 * This module owns the vendor-neutral rules: it turns a parsed API payload or
 * a DOM message node into `AttachmentCandidate[]`, deciding `type`
 * (image | video) and `source` (link | local). It is pure — no Electron, no
 * network, no DB — so the same code runs in the main process, in each vendor
 * preload, and in jsdom unit tests.
 *
 * Classification rules:
 *  - `data:image/*` / `data:video/*`  → local (bytes are inline, decode only).
 *  - `blob:`                          → link (page-bound; the main process
 *                                       cannot fetch it — known blocker).
 *  - `http(s)://`                     → local (downloaded by the main process;
 *                                       demoted back to link when the download
 *                                       fails, so the URL is never lost).
 *  - anything else (relative, about:, …) → ignored.
 *
 * A URL that already appears in the message text is never collected: that link
 * is part of the message content and renders from `content` — collecting it
 * again would render it twice.
 */

export type AttachmentType = 'image' | 'video'
export type AttachmentSource = 'link' | 'local'

export interface AttachmentCandidate {
  url: string
  type: AttachmentType
  source: AttachmentSource
  /** Absolute path of the imported file — set by the main process after a
   *  successful download; absent for link-type attachments. */
  local_path?: string | null
}

/** Custom scheme serving imported attachments to the renderer. Registered by
 *  the main process (`src/main/attachments.ts`) before app ready. */
export const ATTACHMENT_SCHEME = 'douxia-media'
export const ATTACHMENT_HOST = 'attachments'

/** Renderer URL for a local attachment (basename only — files are flat). */
export function localAttachmentUrl(localPath: string): string {
  const name = (localPath.split(/[\\/]/).filter(Boolean).pop()) || ''
  return `${ATTACHMENT_SCHEME}://${ATTACHMENT_HOST}/${encodeURIComponent(name)}`
}

/**
 * Whether an attachment can actually be rendered right now.
 * - `local` needs its imported file;
 * - `link` needs an http(s)/data URL. A `blob:` URL dies with the page that
 *   created it — the row is kept for the record, but rendering it would only
 *   produce a permanently broken image, so the UI skips it.
 */
export function isRenderableAttachment(att: {
  source: AttachmentSource
  url?: string | null
  local_path?: string | null
}): boolean {
  if (att.source === 'local') return !!att.local_path
  const url = (att.url || '').trim()
  return /^https?:\/\//i.test(url) || url.startsWith('data:')
}

const IMAGE_EXTENSIONS = new Set(['png', 'jpg', 'jpeg', 'gif', 'webp', 'bmp', 'avif', 'ico'])
const VIDEO_EXTENSIONS = new Set(['mp4', 'webm', 'mov', 'm4v', 'ogv', 'avi', 'mkv'])
/** Extensions that are never an importable image/video attachment — they veto a
 *  tag/type hint (an `<img src="logo.svg">` is platform chrome, not media). */
const NON_MEDIA_EXTENSIONS = new Set([
  'svg', 'pdf', 'html', 'htm', 'css', 'js', 'json', 'txt', 'xml', 'csv',
  'zip', 'rar', 'gz', 'tar', '7z', 'exe', 'dll', 'apk',
  'doc', 'docx', 'xls', 'xlsx', 'ppt', 'pptx',
  'mp3', 'wav', 'ogg', 'flac', 'm4a', 'aac',
  'ttf', 'woff', 'woff2', 'eot'
])

/** Keys whose value IS (or holds) an attachment reference. */
const MEDIA_KEY_RE =
  /^(attachments?|images?|image_urls?|image_list|img|img_urls?|pictures?|photos?|videos?|video_urls?|video_list|files?|file_list|media|media_list|assets?)$/i
/** Fields of an object that can carry a URL. */
const URL_KEY_RE = /^(url|src|href|uri|download_url|file_url|image_url|video_url|path)$/i
/** Fields that hint the media kind of the URL beside them. */
const TYPE_KEY_RE = /^(type|content_type|mime_type|mime|media_type|kind)$/i
/** Platform chrome that must never be imported (icons, emoji, spinners…). */
const DECORATION_RE = /(emoji|sticker|avatar|icon|logo|loading|spinner)/i

const MAX_DEPTH = 6
const MAX_JSON_NODES = 5000
const MAX_JSON_CANDIDATES = 50
const MAX_DOM_CANDIDATES = 20
/** Guard against absurd values; data URIs can legitimately be large. */
const MAX_URL_LENGTH = 5_000_000
/** Inline emoji are tiny data URIs — not message attachments. */
const MIN_DATA_URL_LENGTH = 512

function urlExtension(url: string): string | null {
  const clean = url.split(/[?#]/)[0]
  const last = clean.split('/').pop() || ''
  const dot = last.lastIndexOf('.')
  if (dot <= 0) return null
  const ext = last.slice(dot + 1).toLowerCase()
  return /^[a-z0-9]{1,5}$/.test(ext) ? ext : null
}

/** Resolve the media kind from the URL first (extension / data-URI mime are
 *  authoritative), falling back to an explicit hint for extension-less URLs
 *  (blob:, signed CDN download links). A known non-media extension vetoes the
 *  hint. */
export function resolveAttachmentType(url: string, hint?: string | null): AttachmentType | null {
  if (url.startsWith('data:')) {
    const mime = (/^data:([^;,]+)/i.exec(url)?.[1] || '').toLowerCase()
    if (mime.startsWith('image/')) return 'image'
    if (mime.startsWith('video/')) return 'video'
    return null
  }

  const ext = urlExtension(url)
  if (ext) {
    if (IMAGE_EXTENSIONS.has(ext)) return 'image'
    if (VIDEO_EXTENSIONS.has(ext)) return 'video'
    if (NON_MEDIA_EXTENSIONS.has(ext)) return null
  }

  const h = (hint || '').trim().toLowerCase()
  if (h === 'image' || h.startsWith('image/')) return 'image'
  if (h === 'video' || h.startsWith('video/')) return 'video'
  return null
}

/** link vs local — see the classification rules in the module doc. */
export function classifyAttachmentSource(url: string): AttachmentSource | null {
  if (/^data:(image|video)\//i.test(url)) return 'local'
  if (/^blob:/i.test(url)) return 'link'
  if (/^https?:\/\//i.test(url)) return 'local'
  return null
}

function makeCandidate(rawUrl: unknown, hint?: string | null): AttachmentCandidate | null {
  if (typeof rawUrl !== 'string') return null
  const url = rawUrl.trim()
  if (!url || url.length > MAX_URL_LENGTH) return null
  const type = resolveAttachmentType(url, hint)
  if (!type) return null
  const source = classifyAttachmentSource(url)
  if (!source) return null
  return { url, type, source }
}

/** Type hint implied by the JSON key a URL was found under. */
function typeHintFromKey(key: string): string | null {
  const k = key.toLowerCase()
  if (k.startsWith('image') || k.startsWith('img') || k === 'photo' || k === 'picture') return 'image'
  if (k.startsWith('video')) return 'video'
  return null
}

function pickUrlField(obj: Record<string, unknown>): string | null {
  for (const key of Object.keys(obj)) {
    if (URL_KEY_RE.test(key)) {
      const v = obj[key]
      if (typeof v === 'string') return v
    }
  }
  return null
}

function pickTypeHint(obj: Record<string, unknown>): string | null {
  for (const key of Object.keys(obj)) {
    if (TYPE_KEY_RE.test(key)) {
      const v = obj[key]
      if (typeof v === 'string') return v
    }
  }
  return null
}

/**
 * Parse an HTTP `Range: bytes=…` header onto an inclusive [start, end] pair
 * clamped to `size`. Returns null for unsupported/unsatisfiable ranges — the
 * caller then serves the full body (200). Used when serving imported media
 * (byte ranges are how `<video>` seeks).
 */
export function parseByteRange(header: string, size: number): { start: number; end: number } | null {
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim())
  if (!m || (!m[1] && !m[2])) return null
  let start: number
  let end: number
  if (!m[1]) {
    // suffix form: the last N bytes
    const suffix = Number(m[2])
    if (!suffix) return null
    start = Math.max(0, size - suffix)
    end = size - 1
  } else {
    start = Number(m[1])
    end = m[2] ? Number(m[2]) : size - 1
  }
  if (start >= size || start > end) return null
  return { start, end: Math.min(end, size - 1) }
}

/**
 * Extract attachments from a parsed API-message payload.
 *
 * Walks the JSON (depth- and node-limited) and accepts a URL when either:
 *  - it sits under a media-ish key (`attachments`, `images`, `files`, …) or a
 *    URL field (`url`, `src`, `image_url`, …) — possibly nested anywhere in
 *    the payload, since vendors wrap attachments differently, or
 *  - it is the URL field of an object that also carries a media type hint
 *    (`type: 'image'`, `content_type: 'video/mp4'`, …) or a media extension.
 *
 * Plain text fields are never scanned — a URL inside the message text renders
 * from `content` and must not be collected (see `text` below).
 *
 * @param parsed the parsed `message.content` JSON (or any nested payload)
 * @param text   the message text already extracted from the same payload —
 *               URLs appearing there are skipped (they render from content)
 */
export function collectAttachmentsFromMessageContent(
  parsed: unknown,
  text?: string
): AttachmentCandidate[] {
  const out: AttachmentCandidate[] = []
  const seen = new Set<string>()
  const body = text || ''
  let nodes = 0

  const push = (url: unknown, hint?: string | null): void => {
    if (out.length >= MAX_JSON_CANDIDATES) return
    const cand = makeCandidate(url, hint)
    if (!cand) return
    if (body.includes(cand.url)) return
    if (seen.has(cand.url)) return
    seen.add(cand.url)
    out.push(cand)
  }

  const visit = (node: unknown, key: string | null, depth: number): void => {
    if (depth > MAX_DEPTH || node === null || node === undefined) return
    if (++nodes > MAX_JSON_NODES) return

    if (typeof node === 'string') {
      if (key && (MEDIA_KEY_RE.test(key) || URL_KEY_RE.test(key))) {
        push(node, typeHintFromKey(key))
      }
      return
    }

    if (Array.isArray(node)) {
      for (const item of node) visit(item, key, depth + 1)
      return
    }

    if (typeof node !== 'object') return
    const obj = node as Record<string, unknown>

    // Typed object: a URL field plus a media kind (or a media URL extension).
    const urlField = pickUrlField(obj)
    if (urlField) push(urlField, pickTypeHint(obj))

    // Recurse into nested structures regardless of key — vendors nest
    // attachments under arbitrary wrappers (`content`, `parts`, `items`, …).
    // String values are only accepted under media/URL keys (see above), so a
    // plain text field can never leak its URL here.
    for (const [k, v] of Object.entries(obj)) {
      if (typeof v === 'string') {
        if (MEDIA_KEY_RE.test(k) || URL_KEY_RE.test(k)) {
          push(v, typeHintFromKey(k) ?? pickTypeHint(obj))
        }
        continue
      }
      visit(v, k, depth + 1)
    }
  }

  visit(parsed, null, 0)
  return out
}

/**
 * Extract attachments from one DOM message node (a chat bubble / list row).
 *
 * Collects `<img>` and `<video>` (or its `<source>`) elements, skipping
 * decoration (emoji/icon/avatar/…), tiny inline data URIs, and URLs already
 * present in the message text.
 *
 * @param root the message element (row/bubble)
 * @param text the message text already extracted from the same element
 */
export function collectAttachmentsFromDom(root: ParentNode, text?: string): AttachmentCandidate[] {
  const out: AttachmentCandidate[] = []
  const seen = new Set<string>()
  const body = text || ''

  const push = (url: unknown, hint: string): void => {
    if (out.length >= MAX_DOM_CANDIDATES) return
    const src = typeof url === 'string' ? url.trim() : ''
    if (!src) return
    if (src.startsWith('data:') && src.length < MIN_DATA_URL_LENGTH) return
    const cand = makeCandidate(src, hint)
    if (!cand) return
    if (body.includes(cand.url)) return
    if (seen.has(cand.url)) return
    seen.add(cand.url)
    out.push(cand)
  }

  const elements = root.querySelectorAll('img, video')
  for (let i = 0; i < elements.length; i++) {
    const el = elements[i]
    const deco = `${el.id || ''} ${el.getAttribute('class') || ''}`
    if (DECORATION_RE.test(deco)) continue

    if (el.tagName.toLowerCase() === 'img') {
      push(el.getAttribute('src') || el.getAttribute('data-src'), 'image')
      continue
    }

    const video = el as HTMLVideoElement
    let src = video.getAttribute('src') || ''
    if (!src) src = video.currentSrc || ''
    if (!src) {
      const source = video.querySelector('source[src]')
      src = source ? source.getAttribute('src') || '' : ''
    }
    push(src, 'video')
  }

  return out
}
