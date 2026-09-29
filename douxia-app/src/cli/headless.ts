/**
 * Headless (Playwright) import — GUI-independent port of the import flow in
 * src/main/ipc.ts (capture:import-all-vendor + doubao capture:import-all).
 *
 * The Playwright page runs WITHOUT the Electron preload, so there is no API
 * interception: messages come from the shared DOM scrapers exposed by the
 * per-vendor capture bundles (window.__douxiaCapture), injected via
 * addInitScript before any page script runs.
 *
 * Group semantics mirror ipc.ts:
 *   doubao  (doubao-projects): scrapeProjectGroups → {name, ids}[] →
 *           only seen ids mapped, first group wins (ipc.ts:2034-2045)
 *   yuanbao (yuanbao-inline):  sidebar projectGroups {name, start, count}
 *           indexed into the ORIGINAL items order; every seen item mapped,
 *           null clears a moved-out group (ipc.ts:2550-2568)
 *
 * The import loop mirrors ipc.ts:3219-3249: never overwrite existing
 * messages with an empty scrape; upsert title/messages otherwise.
 */
import { existsSync } from 'fs'
import { join } from 'path'
import * as L from '../shared/logger'
import { normalizeConversationTitle } from '../shared/title'
import { CliError, type CliIo } from './output'
import type { VendorSpec } from './specs'
import type { AttachmentInput } from '../main/database'

// ── Page adapter ───────────────────────────────────────────────────────────

export interface ImportPage {
  goto(url: string): Promise<void>
  settle(ms: number): Promise<void>
  /** Evaluate a page expression; null when the capture fn is absent or it throws. */
  evaluate<T>(expr: string): Promise<T | null>
  close(): Promise<void>
}

export interface OpenPageOptions {
  headed?: boolean
  storageState?: string | null
  captureBundle?: string | null
  pageConsole?: boolean
  navigationTimeoutMs?: number
}

export type ImportPageFactory = (spec: VendorSpec, opts: OpenPageOptions) => Promise<ImportPage>

/** Build the expression that invokes a window.__douxiaCapture member. */
export function captureExpr(fnName: string): string {
  return `(() => { const c = globalThis.__douxiaCapture; return c && typeof c[${JSON.stringify(fnName)}] === 'function' ? c[${JSON.stringify(fnName)}]() : null })()`
}

/** Resolve out/cli/capture-<vendor>.js from source layout or the bundle. */
export function resolveCaptureBundle(vendor: string): string {
  const file = `capture-${vendor}.js`
  const candidates = [join(__dirname, file), join(__dirname, '..', '..', 'out', 'cli', file)]
  for (const c of candidates) {
    if (existsSync(c)) return c
  }
  throw new CliError('IO', `capture bundle not found for "${vendor}" (looked in: ${candidates.join(', ')}) — run "npm run cli:build" first`)
}

/** Real Playwright-backed page. Lazy-loads playwright (external in bundle). */
export function createPlaywrightFactory(io: CliIo): ImportPageFactory {
  return async (spec: VendorSpec, opts: OpenPageOptions): Promise<ImportPage> => {
    const { chromium } = await import('playwright')
    const browser = await chromium.launch({ headless: !opts.headed })
    try {
      const context = await browser.newContext({
        viewport: { width: 1440, height: 900 },
        storageState: opts.storageState || undefined
      })
      if (opts.captureBundle) await context.addInitScript({ path: opts.captureBundle })
      const page = await context.newPage()
      page.setDefaultNavigationTimeout(opts.navigationTimeoutMs ?? 60_000)
      if (opts.pageConsole) {
        page.on('console', (msg) => {
          if (msg.type() === 'error' || msg.type() === 'warning') io.err(`[page:${msg.type()}] ${msg.text()}`)
        })
      }
      return {
        goto: async (url: string) => {
          const t0 = Date.now()
          await page.goto(url, { waitUntil: 'domcontentloaded' })
          L.info('cli.headless', 'page.goto', { vendor: spec.name, url, duration_ms: Date.now() - t0, status: 'ok' })
        },
        settle: (ms: number) => new Promise((r) => setTimeout(r, ms)),
        evaluate: async <T>(expr: string): Promise<T | null> => {
          try {
            return (await page.evaluate(expr)) as T
          } catch (err) {
            L.warn('cli.headless', 'page.evaluate failed', {
              vendor: spec.name,
              error: err instanceof Error ? err.message : String(err)
            })
            return null
          }
        },
        close: async () => {
          await page.close().catch(() => undefined)
          await context.close().catch(() => undefined)
          await browser.close().catch(() => undefined)
        }
      }
    } catch (err) {
      await browser.close().catch(() => undefined)
      throw err
    }
  }
}

// ── Import orchestration ───────────────────────────────────────────────────

export interface ImportOptions {
  limit?: number
  groups: boolean
  settleMs: number
  retries: number
  headed?: boolean
  pageConsole?: boolean
  storageState?: string | null
  /** capture bundle path; undefined → resolve default out/cli/capture-<vendor>.js; null → inject nothing (fake page) */
  captureBundle?: string | null
}

export interface FailedConversation {
  id: string
  title: string
  reason: string
}

export interface VendorImportResult {
  vendor: string
  discovered: number
  imported: number
  skipped: number
  failed: FailedConversation[]
  groupNames: string[]
  groupsApplied: number
  durationMs: number
}

interface SidebarItem {
  id: string
  title: string
}

interface ProjectGroup {
  name: string
  start?: number
  count?: number
  ids?: string[]
}

interface SidebarResult {
  items: SidebarItem[]
  projectGroups: ProjectGroup[]
}

/** Normalize sidebar payloads (plain array vs {items, projectGroups}). */
export function normalizeSidebar(raw: unknown): SidebarResult {
  if (Array.isArray(raw)) return { items: (raw as SidebarItem[]) || [], projectGroups: [] }
  if (raw && typeof raw === 'object') {
    const o = raw as Partial<SidebarResult>
    return {
      items: Array.isArray(o.items) ? (o.items as SidebarItem[]) : [],
      projectGroups: Array.isArray(o.projectGroups) ? o.projectGroups : []
    }
  }
  return { items: [], projectGroups: [] }
}

function normalizeItem(item: SidebarItem): SidebarItem {
  return {
    id: item && typeof item.id === 'string' ? item.id : '',
    title: normalizeConversationTitle((item && item.title) || '') || '未命名对话'
  }
}

export function validMessages(raw: unknown): { role: 'user' | 'assistant'; content: string; attachments?: AttachmentInput[] }[] {
  if (!Array.isArray(raw)) return []
  const out: { role: 'user' | 'assistant'; content: string; attachments?: AttachmentInput[] }[] = []
  for (const m of raw as { role?: unknown; content?: unknown; attachments?: unknown }[]) {
    if (m && (m.role === 'user' || m.role === 'assistant') && typeof m.content === 'string') {
      const msg: { role: 'user' | 'assistant'; content: string; attachments?: AttachmentInput[] } = {
        role: m.role,
        content: m.content
      }
      const attachments = validAttachments(m.attachments)
      if (attachments.length > 0) msg.attachments = attachments
      out.push(msg)
    }
  }
  return out
}

/** Keep only well-formed attachment candidates (TODO-001). The headless
 *  channel never downloads, so anything without a `local_path` is persisted
 *  as source 'link' (the GUI renders straight from the URL): scrapers classify
 *  http(s)/data URLs as source:'local' and rows carrying that verbatim are
 *  non-renderable (`isRenderableAttachment` requires local_path for 'local')
 *  because no GUI path materializes rows written by the CLI. `blob:` URLs die
 *  with the page session and remain a known limitation. */
function validAttachments(raw: unknown): AttachmentInput[] {
  if (!Array.isArray(raw)) return []
  const out: AttachmentInput[] = []
  for (const a of raw as { type?: unknown; source?: unknown; url?: unknown; local_path?: unknown }[]) {
    if (
      a && (a.type === 'image' || a.type === 'video') &&
      (a.source === 'link' || a.source === 'local') &&
      typeof a.url === 'string' && a.url
    ) {
      const localPath = typeof a.local_path === 'string' && a.local_path ? a.local_path : null
      out.push({
        type: a.type,
        source: localPath ? 'local' : 'link',
        url: a.url,
        local_path: localPath
      })
    }
  }
  return out
}

export async function runVendorImport(
  spec: VendorSpec,
  opts: ImportOptions,
  openPage: ImportPageFactory
): Promise<VendorImportResult> {
  const t0 = Date.now()
  L.checkpoint('cli.headless', { step: 'cli.import', action: 'enter', context: { vendor: spec.name, limit: opts.limit ?? null } })
  const database = await import('../main/database')

  const page = await openPage(spec, {
    headed: opts.headed,
    storageState: opts.storageState,
    captureBundle: opts.captureBundle === undefined ? resolveCaptureBundle(spec.name) : opts.captureBundle,
    pageConsole: opts.pageConsole
  })

  const result: VendorImportResult = {
    vendor: spec.name,
    discovered: 0,
    imported: 0,
    skipped: 0,
    failed: [],
    groupNames: [],
    groupsApplied: 0,
    durationMs: 0
  }

  try {
    await page.goto(spec.homeUrl)
    await page.settle(opts.settleMs)

    const rawSidebar = await page.evaluate<unknown>(captureExpr(spec.sidebarFn))
    const sidebar = normalizeSidebar(rawSidebar)
    sidebar.items = sidebar.items.map(normalizeItem).filter((i) => i.id)
    result.discovered = sidebar.items.length

    if (sidebar.items.length === 0) {
      throw new CliError(
        'SCRAPE',
        `no conversations discovered in the ${spec.displayName} sidebar — make sure you are logged in (douxia auth login --vendor ${spec.name})`
      )
    }

    const targets = opts.limit !== undefined ? sidebar.items.slice(0, Math.max(0, opts.limit)) : sidebar.items

    // Titles stage: target conversations get metadata upserted so a later
    // per-conversation failure never loses the sidebar title. Scoped to
    // `targets`, so `--limit` has no side effects beyond the limit. Rows whose
    // local status is not 'active' are skipped: upsertConversationMeta forces
    // status='active' on UPDATE (database.ts), and a CLI re-import must never
    // resurrect locally soft-deleted/archived conversations — GUI full import
    // never touches status at all.
    for (const item of targets) {
      const existing = database.getConversationByVendorId(spec.name, item.id)
      if (existing && existing.status !== 'active') continue
      database.upsertConversationMeta({
        vendor: spec.name,
        vendor_id: item.id,
        doubao_id: spec.name === 'doubao' ? item.id : undefined,
        title: item.title,
        source_url: spec.getChatPageUrl(item.id)
      })
    }

    const idToGroup = await captureGroups(page, spec, opts, sidebar, result)

    for (let i = 0; i < targets.length; i++) {
      const item = targets[i]
      const chatUrl = spec.getChatPageUrl(item.id)
      try {
        const scraped = await scrapeConversation(page, spec, chatUrl, opts)
        const existing = database.getConversationByVendorId(spec.name, item.id)
        const messages = scraped ? validMessages(scraped.messages) : []

        if (messages.length === 0 && existing && existing.message_count > 0) {
          result.skipped++
          L.info('cli.headless', 'import.conv', { vendor: spec.name, index: i + 1, total: targets.length, title: item.title, status: 'skipped' })
          continue
        }

        database.upsertConversation({
          vendor: spec.name,
          vendor_id: item.id,
          doubao_id: spec.name === 'doubao' ? item.id : undefined,
          title: (scraped && scraped.title) || item.title,
          source_url: chatUrl,
          group_name: idToGroup.get(item.id) ?? undefined,
          messages
        })
        result.imported++
        L.info('cli.headless', 'import.conv', { vendor: spec.name, index: i + 1, total: targets.length, title: item.title, messages: messages.length, status: 'ok' })
      } catch (err) {
        const reason = err instanceof Error ? err.message : String(err)
        result.failed.push({ id: item.id, title: item.title, reason })
        L.errorWithStack('cli.headless', `import failed for "${item.title}"`, err, 'IMPORT_CONV_ERROR')
      }
    }

    result.durationMs = Date.now() - t0
    L.checkpoint('cli.headless', {
      step: 'cli.import',
      action: 'exit',
      result: result.failed.length > 0 ? 'failed' : 'success',
      durationMs: result.durationMs,
      context: {
        vendor: spec.name,
        discovered: result.discovered,
        imported: result.imported,
        skipped: result.skipped,
        failed: result.failed.length
      }
    })
    return result
  } catch (err) {
    result.durationMs = Date.now() - t0
    L.checkpoint('cli.headless', {
      step: 'cli.import',
      action: 'error',
      result: 'failed',
      durationMs: result.durationMs,
      context: { vendor: spec.name, error: err instanceof Error ? err.message : String(err) }
    })
    throw err
  } finally {
    await page.close().catch(() => undefined)
  }
}

interface ScrapeResult {
  id?: string
  title?: string
  messages?: unknown
}

async function scrapeConversation(
  page: ImportPage,
  spec: VendorSpec,
  chatUrl: string,
  opts: ImportOptions
): Promise<ScrapeResult | null> {
  const attempts = Math.max(1, opts.retries + 1)
  for (let attempt = 1; attempt <= attempts; attempt++) {
    if (attempt > 1) await page.settle(opts.settleMs)
    await page.goto(chatUrl)
    await page.settle(opts.settleMs)

    let scraped = await page.evaluate<ScrapeResult>(captureExpr(spec.scrapeFn))
    if (spec.scrollFallbackFn && (!scraped || !Array.isArray(scraped.messages) || scraped.messages.length === 0)) {
      const more = await page.evaluate<unknown>(captureExpr(spec.scrollFallbackFn))
      const extra = validMessages(more)
      if (extra.length > 0) {
        scraped = { ...(scraped || {}), messages: [...validMessages(scraped && scraped.messages), ...extra] }
      }
    }
    if (scraped && Array.isArray(scraped.messages) && scraped.messages.length > 0) return scraped
    if (attempt === attempts) return scraped
    L.warn('cli.headless', 'empty scrape, retrying', { vendor: spec.name, url: chatUrl, attempt, max: attempts })
  }
  return null
}

const DOUBAO_GROUP_CAPTURE_TIMEOUT_MS = 45_000

/**
 * Best-effort doubao「项目」group capture — mirrors ipc.ts requestVendorGroups
 * (src/main/ipc.ts:1886-1918): resolves [] on timeout, malformed payload, or a
 * rejected evaluate so a changed/hidden DOM can never abort an import (stored
 * group values simply stay untouched). Tells the page to wind its group scrape
 * down (abortGroupScrape) whenever we stop waiting for it.
 */
async function captureDoubaoGroups(page: ImportPage, spec: VendorSpec): Promise<ProjectGroup[]> {
  const sanitize = (raw: unknown): ProjectGroup[] => {
    if (!Array.isArray(raw)) return []
    const out: ProjectGroup[] = []
    for (const g of raw) {
      if (!g || typeof g.name !== 'string' || !g.name.trim() || !Array.isArray(g.ids)) continue
      const ids = g.ids.filter((id: unknown) => typeof id === 'string' && id)
      if (ids.length === 0) continue
      out.push({ ...g, name: g.name.trim(), ids })
    }
    return out
  }

  let timer: ReturnType<typeof setTimeout> | undefined
  try {
    const evaluatePromise = page.evaluate<unknown>(captureExpr('scrapeProjectGroups'))
    // The in-flight evaluate cannot be interrupted synchronously; on timeout we
    // stop waiting, ask the page to abort, and continue with [] (the abandoned
    // promise is settled/closed when the page closes in runVendorImport's finally).
    const raw = await Promise.race([
      evaluatePromise,
      new Promise<'__timeout__'>((resolve) => {
        timer = setTimeout(() => resolve('__timeout__'), DOUBAO_GROUP_CAPTURE_TIMEOUT_MS)
      })
    ])
    evaluatePromise.catch(() => undefined)
    if (raw === '__timeout__') {
      L.warn('cli.headless', 'group capture timed out', {
        vendor: spec.name,
        timeout_ms: DOUBAO_GROUP_CAPTURE_TIMEOUT_MS
      })
      await page.evaluate(captureExpr('abortGroupScrape')).catch(() => undefined)
      return []
    }
    return sanitize(raw)
  } catch (err) {
    L.warn('cli.headless', 'group capture failed — continuing without groups', {
      vendor: spec.name,
      error: err instanceof Error ? err.message : String(err)
    })
    await page.evaluate(captureExpr('abortGroupScrape')).catch(() => undefined)
    return []
  } finally {
    if (timer) clearTimeout(timer)
  }
}

async function captureGroups(
  page: ImportPage,
  spec: VendorSpec,
  opts: ImportOptions,
  sidebar: SidebarResult,
  result: VendorImportResult
): Promise<Map<string, string | null>> {
  const database = await import('../main/database')
  const idToGroup = new Map<string, string | null>()

  if (!opts.groups || spec.groupMode === 'none') return idToGroup

  if (spec.groupMode === 'doubao-projects') {
    const groups = await captureDoubaoGroups(page, spec)
    for (const g of groups) {
      if (!g || !g.name || !Array.isArray(g.ids)) continue
      for (const id of g.ids) {
        if (id && !idToGroup.has(id)) idToGroup.set(id, g.name)
      }
    }
    result.groupNames = groups.filter((g) => g && g.name).map((g) => g.name)
  } else if (spec.groupMode === 'yuanbao-inline' && sidebar.projectGroups.length > 0) {
    for (const item of sidebar.items) idToGroup.set(item.id, null)
    for (const pg of sidebar.projectGroups) {
      if (!pg.name || pg.start === undefined || pg.count === undefined) continue
      for (let k = pg.start; k < pg.start + pg.count; k++) {
        const item = sidebar.items[k]
        if (item) idToGroup.set(item.id, pg.name)
      }
    }
    result.groupNames = sidebar.projectGroups.map((pg) => pg.name)
  }

  if (idToGroup.size > 0) {
    result.groupsApplied = database.applyConversationGroupMapping(spec.name, idToGroup)
    L.info('cli.headless', 'group.sync', {
      vendor: spec.name,
      seen: idToGroup.size,
      grouped: [...idToGroup.values()].filter(Boolean).length,
      rows_updated: result.groupsApplied
    })
  } else {
    L.info('cli.headless', 'group.sync', { vendor: spec.name, seen: 0, note: 'no groups captured — stored values untouched' })
  }
  return idToGroup
}
