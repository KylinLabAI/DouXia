/**
 * Pure, framework-free helpers for Doubao conversation import.
 *
 * These mirror the in-page extraction that previously lived inside an
 * `executeJavaScript` string, so the exact same logic can be unit-tested
 * offline (replaying recorded API responses) instead of requiring a live
 * import every time. Keep this module dependency-free (no Electron).
 *
 * The second half holds the page-side extraction functions moved verbatim
 * from `src/preload/doubao-capture.ts` (DOM scraping + sidebar/group scrapes)
 * so the GUI preload and the CLI headless import share one implementation.
 * Nothing here touches the DOM at module scope — callers must run in a
 * browser context (preload or injected page bundle).
 */
import * as L from './logger'
import { normalizeConversationTitle } from './title'
import { folderRowName, isPlausibleGroupName, rowOwnText } from './doubao-group-name'
import { collectAttachmentsFromDom, type AttachmentCandidate } from './message-attachments'
import { unavailableGroupCapture, type GroupCaptureReason, type GroupCaptureResult } from './group-capture'

export interface RawDoubaoMessage {
  tts_content?: string
  content?: unknown
  text?: string
  create_time?: number | string
  user_type?: number
  role?: string
}

/** Extract the displayable text of a single Doubao message. */
export function extractMessageText(m: RawDoubaoMessage): string {
  let text = ''
  if (typeof m.tts_content === 'string' && m.tts_content.trim()) {
    text = m.tts_content
  } else if (typeof m.content === 'string') {
    const c = m.content.trim()
    if (c.charAt(0) === '{') {
      try {
        const o = JSON.parse(c)
        if (o && typeof o.text === 'string') text = o.text
      } catch {
        /* ignore malformed content json */
      }
    } else {
      text = c
    }
  } else if (m.content && typeof (m.content as { text?: unknown }).text === 'string') {
    text = (m.content as { text: string }).text
  } else if (typeof m.text === 'string') {
    text = m.text
  }
  // Collapse newlines / control chars and excess whitespace into one clean line.
  // eslint-disable-next-line no-control-regex -- stripping control chars is the point
  return text.replace(/[\r\n\t\u0000-\u001f]+/g, ' ').replace(/\s{2,}/g, ' ').trim()
}

/**
 * Pick the conversation title and start time from a raw message list.
 * Returns the UNNORMALIZED title — normalization (e.g. JSON-blob -> 未命名对话)
 * is applied later at the merge stage. `created` is the first message's
 * create_time as a string (empty when unknown).
 */
export function extractTitleAndCreateTime(messages: RawDoubaoMessage[]): { title: string; created: string } {
  const arr = (messages || []).map((m) => ({
    text: extractMessageText(m),
    user: m.user_type === 1 || m.role === 'user',
    ct: m.create_time != null ? Number(m.create_time) : NaN,
  }))
  // Oldest-first: the API returns newest-first, but a conversation's title is
  // its opening user message.
  arr.sort((a, b) => (isNaN(a.ct) ? 1e15 : a.ct) - (isNaN(b.ct) ? 1e15 : b.ct))

  let title = ''
  let created = ''
  for (const it of arr) {
    if (it.user && it.text) {
      title = it.text.slice(0, 120)
      if (!isNaN(it.ct)) created = String(it.ct)
      break
    }
  }
  if (!title) {
    for (const it of arr) {
      if (it.text) {
        title = it.text.slice(0, 120)
        if (!isNaN(it.ct)) created = String(it.ct)
        break
      }
    }
  }
  return { title, created }
}

export { normalizeConversationTitle }

/**
 * Resolve the title to store when upserting a conversation that already exists.
 *
 * The import layer may compute the unnamed-conversation fallback (`未命名对话`)
 * when a conversation has no usable title. We must NOT let that fallback clobber a
 * real existing title — but we MUST let it replace a junk/JSON-blob title left
 * behind by an earlier (pre-fix) import. So "keep the existing title" only applies
 * when the existing title is genuinely good (a real title that is not itself a
 * sanitized fallback or a JSON blob).
 */
export function resolveImportTitle(existingTitle: string, newTitle: string): string {
  const existing = existingTitle || ''
  const existingIsGood = existing !== '未命名对话' && normalizeConversationTitle(existing) !== '未命名对话'
  if (newTitle === '未命名对话' && existingIsGood) return existing
  return newTitle
}

/**
 * TODO-040 — read the project membership carried by the `recent_conv` API.
 * A conversation without a project has an empty ID; that is group-eligible=false,
 * not a missing group to report as part of coverage.
 */
export function extractDoubaoProjectId(conversation: unknown): string {
  const ref = (conversation as { project_reference?: unknown } | null)?.project_reference
  const id = (ref as { project_id?: unknown } | null)?.project_id
  return typeof id === 'string' ? id.trim() : id == null ? '' : String(id).trim()
}

export interface DoubaoProjectRecord {
  id: string
  name: string
}

export interface DoubaoProjectListPage {
  projects: DoubaoProjectRecord[]
  hasMore: boolean
  nextCursor: string | null
}

/**
 * Parse one `/im/project/list` (cmd 4605) response. Only active projects carry
 * a usable id → name mapping. An invalid page throws so the importer keeps its
 * DOM scrape fallback instead of planning a partial mapping.
 */
export function parseDoubaoProjectListPage(response: unknown): DoubaoProjectListPage {
  const body = (response as { downlink_body?: { list_projects_downlink_body?: unknown } } | null)
    ?.downlink_body?.list_projects_downlink_body as {
      projects?: unknown
      has_more?: unknown
      hasMore?: unknown
      next_cursor?: unknown
      nextCursor?: unknown
      cursor?: unknown
    } | undefined
  if (!body || !Array.isArray(body.projects)) {
    throw new Error('Doubao project list page is invalid')
  }
  const rawProjects = body.projects as Record<string, unknown>[]
  const projects: DoubaoProjectRecord[] = []
  for (const project of rawProjects) {
    if (project?.status !== 1 && project?.status !== '1') continue
    const id = project.project_id ?? project.projectId
    const name = typeof project.name === 'string' ? project.name.trim() : ''
    if ((id == null || String(id).trim() === '') || !name) continue
    projects.push({ id: String(id).trim(), name })
  }
  const hasMoreValue = body.has_more ?? body.hasMore
  const hasMore = hasMoreValue === true
    || hasMoreValue === 1
    || (typeof hasMoreValue === 'string' && ['true', '1'].includes(hasMoreValue.trim().toLowerCase()))
    // A full page without the flag has the same shape as recent_conv's older
    // response: keep paginating instead of silently dropping later projects.
    || (hasMoreValue == null && rawProjects.length >= 100)
  const rawCursor = body.next_cursor ?? body.nextCursor ?? body.cursor
  const nextCursor = rawCursor == null ? null : String(rawCursor).trim() || null
  return { projects, hasMore, nextCursor }
}

/**
 * TODO-041 — map `recent_conv.project_reference.project_id` to the platform's
 * project name without requiring the user to open the「项目」page first.
 * Conversations without a project stay out of the result.
 */
export function buildDoubaoProjectGroupResult(
  projects: Iterable<DoubaoProjectRecord>,
  conversations: Iterable<{ id: string; projectId: string }>
): GroupCaptureResult {
  const nameById = new Map<string, string>()
  for (const project of projects) {
    if (project.id && project.name && !nameById.has(project.id)) {
      nameById.set(project.id, project.name)
    }
  }

  const idsByName = new Map<string, string[]>()
  const seenConversationIds = new Set<string>()
  for (const conversation of conversations) {
    const id = String(conversation?.id || '').trim()
    if (!id || seenConversationIds.has(id)) continue
    const name = nameById.get(String(conversation?.projectId || '').trim())
    if (!name) continue
    seenConversationIds.add(id)
    const ids = idsByName.get(name)
    if (ids) ids.push(id)
    else idsByName.set(name, [id])
  }

  const groups = Array.from(idsByName, ([name, ids]) => ({ name, ids }))
  return {
    groups,
    status: groups.length > 0 ? 'ok' : 'unavailable',
    reason: groups.length > 0 ? null : 'NO_PROJECT_SECTION',
  }
}

/**
 * Merge independent group captures with API project names first and DOM scrape
 * names as a gap filler. First-wins id mapping keeps a stale DOM row from
 * overwriting the authoritative API name. When nothing was captured, the DOM
 * reason is preferred so an actionable readiness failure is not hidden behind
 * an API-only reason.
 */
export function mergeDoubaoGroupCaptureResults(
  ...sources: GroupCaptureResult[]
): GroupCaptureResult {
  const nameById = new Map<string, string>()
  for (const source of sources) {
    if (source.status !== 'ok') continue
    for (const group of source.groups) {
      if (!group?.name) continue
      for (const id of group.ids) {
        if (id && !nameById.has(id)) nameById.set(id, group.name)
      }
    }
  }

  const idsByName = new Map<string, string[]>()
  for (const [id, name] of nameById) {
    const ids = idsByName.get(name)
    if (ids) ids.push(id)
    else idsByName.set(name, [id])
  }
  const groups = Array.from(idsByName, ([name, ids]) => ({ name, ids }))
  if (groups.length > 0) return { groups, status: 'ok', reason: null }

  for (let i = sources.length - 1; i >= 0; i--) {
    if (sources[i].reason) return unavailableGroupCapture(sources[i].reason!)
  }
  return unavailableGroupCapture('NO_CHAT_LINKS')
}

// ─── Page-side extraction (moved verbatim from src/preload/doubao-capture.ts) ───
//
// These run against `document` / `window`, so they are only *called* from a
// browser context (GUI preload or the CLI headless page bundle). Importing this
// module from Node/main is safe: nothing touches the DOM at module scope.

/**
 * Extract all visible conversation messages from the doubao page.
 * Uses multiple heuristic strategies since doubao uses obfuscated class names.
 * Image/video nodes inside a row become attachment candidates (TODO-001).
 */
export function extractMessagesFromDOM(): { role: string; content: string; attachments: AttachmentCandidate[] }[] {
  const messages: { role: string; content: string; attachments: AttachmentCandidate[] }[] = []

  // ═══ Primary: Find .list_items virtual list container ═══
  const listItems = document.querySelector('.list_items')
  if (listItems) {
    const rows = listItems.children
    for (let i = 0; i < rows.length; i++) {
      const row = rows[i] as HTMLElement
      const text = (row.textContent || '').trim()
      // Skip padding/indicator rows
      if (row.innerHTML.indexOf('v_list_top_indicator') !== -1) continue
      if (row.innerHTML.indexOf('v_list_bottom_indicator') !== -1) continue
      const attachments = collectAttachmentsFromDom(row, text)
      // A text-less row is kept when it carries media (image-only message).
      if (text.length < 2 && attachments.length === 0) continue
      // Determine role: assistant messages have data-copy-telemetry attribute
      // (justify-end exists in ALL rows via a hidden spacer, so it's unreliable)
      let role: string = 'user'
      if (row.querySelector('[data-copy-telemetry]')) role = 'assistant'
      messages.push({ role, content: text.slice(0, 30000), attachments })
    }
  }

  // ═══ Fallback: scrollable container approach ═══
  if (messages.length === 0) {
    const mainArea = document.querySelector('main') || document.querySelector('[role="main"]') || document.body
    const allDivs = mainArea.querySelectorAll('div')
    let chatContainer: Element | null = null
    for (let ci = 0; ci < allDivs.length; ci++) {
      const c = allDivs[ci] as HTMLElement
      const style = window.getComputedStyle(c)
      if (
        c.scrollHeight > c.clientHeight + 50 &&
        (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay') &&
        c.clientHeight > 200
      ) {
        const chatLinks = c.querySelectorAll('a[href*="/chat/"]')
        if (chatLinks.length === 0) {
          chatContainer = c
          break
        }
      }
    }
    if (chatContainer) {
      const li = chatContainer.querySelector('.list_items')
      if (li) {
        const rs = li.children
        for (let ri = 0; ri < rs.length; ri++) {
          const r = rs[ri] as HTMLElement
          const t = (r.textContent || '').trim()
          if (r.innerHTML.indexOf('v_list_top_indicator') !== -1) continue
          if (r.innerHTML.indexOf('v_list_bottom_indicator') !== -1) continue
          const attachments = collectAttachmentsFromDom(r, t)
          if (t.length < 2 && attachments.length === 0) continue
          let rl: string = 'user'
          if (r.querySelector('[data-copy-telemetry]')) rl = 'assistant'
          messages.push({ role: rl, content: t.slice(0, 30000), attachments })
        }
      }
    }
  }

  return messages
}

/**
 * Extract conversation ID from the current URL.
 * Doubao URL pattern: /chat/{conversation_id}
 */
export function extractConversationId(): string {
  const url = window.location.href
  // Pattern: /chat/xxx where xxx is a numeric conversation ID (not subpages like 'create-image')
  const match = url.match(/\/chat\/(\d{10,})/)
  if (match) return match[1]
  return ''
}

/**
 * Extract conversation title from the page.
 */
export function extractTitle(): string {
  // Try the sidebar's active/selected conversation item
  const activeSelectors = [
    '[class*="active"] [class*="title"]',
    '[class*="selected"] [class*="title"]',
    '[data-state="active"] .truncate',
    '[class*="active"] .truncate',
    'a[href*="/chat/"][class*="active"]',
    'a[href*="/chat/"][aria-current]'
  ]
  for (const sel of activeSelectors) {
    const el = document.querySelector(sel)
    if (el?.textContent?.trim()) {
      return el.textContent.trim()
    }
  }

  // Try document.title — doubao sets it to "conversation_title - 豆包"
  const docTitle = document.title || ''
  const titleMatch = docTitle.match(/^(.+?)\s*[-–—|]\s*豆包/)
  if (titleMatch && titleMatch[1].trim()) {
    return titleMatch[1].trim()
  }
  // If title is not generic, use it as-is
  const genericTitles = ['豆包', 'doubao', 'loading']
  const isGeneric = genericTitles.some((g) => docTitle.toLowerCase().trim() === g.toLowerCase())
  if (docTitle && !isGeneric) {
    return docTitle.trim()
  }

  // Try first user message as title
  const listItems = document.querySelector('.list_items')
  if (listItems) {
    for (let i = 0; i < listItems.children.length; i++) {
      const row = listItems.children[i] as HTMLElement
      const text = (row.textContent || '').trim()
      if (text.length < 2) continue
      if (row.innerHTML.indexOf('v_list_top_indicator') !== -1) continue
      if (row.innerHTML.indexOf('v_list_bottom_indicator') !== -1) continue
      if (!row.querySelector('[data-copy-telemetry]')) {
        return text.substring(0, 50)
      }
    }
  }

  return '未命名对话'
}

/**
 * Full page scrape — called on demand (manual capture) or periodically (auto capture).
 */
export function scrapeCurrentConversation(): {
  id: string
  title: string
  url: string
  messages: { role: string; content: string; attachments: AttachmentCandidate[] }[]
} | null {
  const id = extractConversationId()
  // Only capture if we're on an actual conversation page with a valid ID
  if (!id) return null

  const messages = extractMessagesFromDOM()
  if (messages.length === 0) return null

  return {
    id,
    title: normalizeConversationTitle(extractTitle()),
    url: window.location.href,
    messages
  }
}

/**
 * Scrape the sidebar to get a list of all visible conversations.
 * Uses multiple strategies to handle doubao's obfuscated SPA DOM.
 */
export function scrapeSidebarConversations(): { id: string; title: string }[] {
  const seen = new Set<string>()
  const items: { id: string; title: string }[] = []

  function addItem(id: string, title: string): void {
    if (seen.has(id)) return
    // Only accept numeric IDs (doubao conversation IDs are large numbers)
    if (!/^\d+$/.test(id)) return
    // Filter out known non-conversation IDs; collapse repeated-title scrape artifacts
    const trimmed = normalizeConversationTitle(title).trim()
    if (!trimmed || trimmed.length > 200) return
    seen.add(id)
    items.push({ id, title: trimmed })
  }

  // Strategy 1: All <a> tags anywhere with /chat/{numericId} in href
  document.querySelectorAll('a[href*="/chat/"]').forEach((link) => {
    const href = link.getAttribute('href') || ''
    const match = href.match(/\/chat\/(\d+)/)
    if (match) {
      addItem(match[1], link.textContent?.trim() || '未命名')
    }
  })

  // Strategy 2: Any element with href attribute (React Router sometimes uses non-a elements)
  document.querySelectorAll('[href*="/chat/"]').forEach((el) => {
    const href = el.getAttribute('href') || ''
    const match = href.match(/\/chat\/(\d+)/)
    if (match) {
      addItem(match[1], el.textContent?.trim() || '未命名')
    }
  })

  // Strategy 3: Look for elements with data attributes containing /chat/ paths
  document.querySelectorAll('[data-href*="/chat/"], [data-url*="/chat/"], [data-path*="/chat/"]').forEach((el) => {
    for (const attr of ['data-href', 'data-url', 'data-path']) {
      const val = el.getAttribute(attr) || ''
      const match = val.match(/\/chat\/(\d+)/)
      if (match) {
        addItem(match[1], el.textContent?.trim() || '未命名')
      }
    }
  })

  L.clog("doubao-capture", '[douxia] scrapeSidebarConversations found', items.length, 'items:', items.map(i => i.title).join(', '))

  return items
}

/**
 * Find all scrollable containers in the sidebar area.
 */
export function findSidebarScrollContainers(): HTMLElement[] {
  const containers: HTMLElement[] = []
  const seen = new Set<HTMLElement>()

  // Strategy 1: Named semantic elements
  const namedCandidates = document.querySelectorAll(
    'nav, aside, [class*="sidebar"], [class*="conversation"], [class*="chat-list"], ' +
    '[class*="history"], [class*="session"], [class*="sider"], [class*="panel"]'
  )
  for (const el of namedCandidates) {
    const htmlEl = el as HTMLElement
    if (htmlEl.scrollHeight > htmlEl.clientHeight + 20 && !seen.has(htmlEl)) {
      seen.add(htmlEl)
      containers.push(htmlEl)
    }
  }

  // Strategy 2: Any scrollable div on the left side of the page
  const allDivs = document.querySelectorAll('div')
  for (const div of allDivs) {
    const htmlDiv = div as HTMLElement
    if (seen.has(htmlDiv)) continue
    const rect = htmlDiv.getBoundingClientRect()
    const style = window.getComputedStyle(htmlDiv)
    const overflowY = style.overflowY
    // Must be on the left side, reasonably sized, and actually scrollable
    if (
      rect.left < 400 &&
      rect.width > 100 && rect.width < 600 &&
      rect.height > 150 &&
      htmlDiv.scrollHeight > htmlDiv.clientHeight + 20 &&
      (overflowY === 'auto' || overflowY === 'scroll' || overflowY === 'overlay')
    ) {
      seen.add(htmlDiv)
      containers.push(htmlDiv)
    }
  }

  return containers
}

/**
 * Upper bound on expand clicks per `expandAllSidebarSections` call (TODO-016):
 * candidates scale with sidebar size across 11 overlapping selector groups and
 * every click costs a fixed sleep, so clicking used to be unbounded.
 */
export const MAX_SIDEBAR_EXPAND_CLICKS = 60

/**
 * Try to expand all collapsible date sections in the sidebar.
 * Doubao groups conversations by date: 今天, 昨天, 7天内, 30天内, 更早, etc.
 * These may be collapsed and need clicking to expand.
 *
 * Clicking is bounded (TODO-016): hidden 0×0 measurement clones are skipped
 * and the total click count is capped — candidates scale with sidebar size
 * and every click sleeps, so unbounded clicking used to blow the group
 * scrape's time budget.
 */
export async function expandAllSidebarSections(shouldAbort?: () => boolean): Promise<void> {
  // Look for expand/collapse toggles, date group headers, etc.
  const expandSelectors = [
    // Common patterns for expandable sections
    '[class*="expand"]',
    '[class*="collapse"]',
    '[class*="toggle"]',
    '[class*="group-header"]',
    '[class*="date-group"]',
    '[class*="section-header"]',
    '[class*="fold"]',
    '[class*="more"]',
    '[aria-expanded="false"]',
    '[data-expanded="false"]'
  ]

  let clicks = 0
  const stop = () => clicks >= MAX_SIDEBAR_EXPAND_CLICKS || (shouldAbort?.() ?? false)

  for (const selector of expandSelectors) {
    if (stop()) return
    try {
      const elements = document.querySelectorAll(selector)
      for (const el of elements) {
        if (stop()) return
        const htmlEl = el as HTMLElement
        const rect = htmlEl.getBoundingClientRect()
        // 0×0 = not rendered: doubao's visibility:hidden measurement clones.
        // Clicking them expanded nothing yet burned the click budget.
        if (rect.width === 0 || rect.height === 0) continue
        // Only click if it looks like a sidebar element (left side of page)
        if (rect.left < 400 && rect.width < 600) {
          htmlEl.click()
          clicks++
          await new Promise((r) => setTimeout(r, 300))
        }
      }
    } catch { /* ignore */ }
  }

  // Also look for "显示更多" / "加载更多" / "more" type buttons in the sidebar
  const allButtons = document.querySelectorAll('button, [role="button"], span[class*="more"], div[class*="more"]')
  for (const btn of allButtons) {
    if (stop()) return
    const text = (btn.textContent || '').trim()
    const htmlBtn = btn as HTMLElement
    const rect = htmlBtn.getBoundingClientRect()
    if (
      rect.width > 0 && rect.height > 0 &&
      rect.left < 400 && rect.width < 600 &&
      (text.includes('更多') || text.includes('加载') || text.includes('展开') ||
       text.includes('more') || text.includes('load') || text.includes('expand'))
    ) {
      L.clog("doubao-capture", '[douxia] Clicking expand button:', text)
      htmlBtn.click()
      clicks++
      await new Promise((r) => setTimeout(r, 500))
    }
  }
}

/**
 * Log sidebar DOM structure for debugging.
 */
export function logSidebarStructure(): void {
  // Find sidebar-like containers and log their structure
  const sidebarCandidates = document.querySelectorAll('nav, aside, [class*="sidebar"], [class*="sider"]')
  for (const sidebar of sidebarCandidates) {
    const rect = (sidebar as HTMLElement).getBoundingClientRect()
    if (rect.left > 400) continue // Skip right-side elements

    L.clog("doubao-capture", '[douxia] Sidebar element:', sidebar.tagName, 'class:', (sidebar.className || '').slice(0, 100))
    L.clog("doubao-capture", '[douxia]   size:', Math.round(rect.width), 'x', Math.round(rect.height),
      'scrollH:', (sidebar as HTMLElement).scrollHeight, 'clientH:', (sidebar as HTMLElement).clientHeight)

    // Log direct children count and types
    const children = sidebar.children
    L.clog("doubao-capture", '[douxia]   children:', children.length)
    for (let i = 0; i < Math.min(children.length, 10); i++) {
      const child = children[i] as HTMLElement
      const childRect = child.getBoundingClientRect()
      const linkCount = child.querySelectorAll('a[href*="/chat/"]').length
      L.clog("doubao-capture", `[douxia]   child[${i}]: ${child.tagName} class="${(child.className || '').slice(0, 60)}" links=${linkCount} h=${Math.round(childRect.height)}`)
    }
    if (children.length > 10) {
      L.clog("doubao-capture", `[douxia]   ... and ${children.length - 10} more children`)
    }
  }

  // Count all chat links on the page
  const allChatLinks = document.querySelectorAll('a[href*="/chat/"]')
  L.clog("doubao-capture", '[douxia] Total <a> with /chat/ href:', allChatLinks.length)

  // Log unique IDs found
  const ids = new Set<string>()
  allChatLinks.forEach(link => {
    const href = link.getAttribute('href') || ''
    const match = href.match(/\/chat\/(\d+)/)
    if (match) ids.add(match[1])
  })
  L.clog("doubao-capture", '[douxia] Unique conversation IDs found:', ids.size)
}

/**
 * Scroll the sidebar to load all lazy-loaded conversation items.
 * Returns the final list of conversation items after scrolling.
 */
export async function scrollAndScrapeSidebar(): Promise<{ id: string; title: string }[]> {
  L.clog("doubao-capture", '[douxia] Starting sidebar scrape...')

  // Step 0: Log sidebar structure for debugging
  logSidebarStructure()

  // Step 1: Try expanding all collapsed sections first
  L.clog("doubao-capture", '[douxia] Expanding collapsed sections...')
  await expandAllSidebarSections()
  await new Promise((r) => setTimeout(r, 1000))

  // Step 2: Get initial count
  let currentItems = scrapeSidebarConversations()
  L.clog("doubao-capture", '[douxia] After expansion:', currentItems.length, 'conversations visible')

  // Step 3: Find scrollable containers and scroll them
  const scrollContainers = findSidebarScrollContainers()
  L.clog("doubao-capture", '[douxia] Found', scrollContainers.length, 'scrollable sidebar containers')

  if (scrollContainers.length === 0) {
    // If no scrollable container found, try the whole document body left area
    L.clog("doubao-capture", '[douxia] No scrollable containers, trying body scroll...')
    return currentItems
  }

  // Scroll each container to load all items
  for (let ci = 0; ci < scrollContainers.length; ci++) {
    const container = scrollContainers[ci]
    const containerInfo = `container ${ci + 1}/${scrollContainers.length} (${container.tagName}.${(container.className || '').slice(0, 40)})`

    L.clog("doubao-capture", `[douxia] Scrolling ${containerInfo}, scrollH=${container.scrollHeight}, clientH=${container.clientHeight}`)

    let previousCount = currentItems.length
    let noChangeRounds = 0
    const maxScrollAttempts = 150

    for (let attempt = 0; attempt < maxScrollAttempts; attempt++) {
      // Scroll down incrementally using WheelEvent (required for doubao virtual scroll)
      const scrollStep = container.clientHeight * 0.6
      container.dispatchEvent(new WheelEvent('wheel', {
        deltaY: scrollStep,
        deltaMode: 0,
        bubbles: true,
        cancelable: true
      }))
      container.scrollTop += scrollStep
      container.dispatchEvent(new Event('scroll', { bubbles: true }))

      // Periodically try absolute bottom and expand buttons
      if (attempt % 10 === 9) {
        for (let w = 0; w < 5; w++) {
          container.dispatchEvent(new WheelEvent('wheel', { deltaY: 400, deltaMode: 0, bubbles: true, cancelable: true }))
        }
        container.scrollTop = container.scrollHeight
        container.dispatchEvent(new Event('scroll', { bubbles: true }))
        await expandAllSidebarSections()
      }

      // Wait for lazy loading
      await new Promise((r) => setTimeout(r, 500))

      currentItems = scrapeSidebarConversations()

      if (currentItems.length === previousCount) {
        noChangeRounds++
        // On first stall, try aggressive wheel scrolling
        if (noChangeRounds === 1) {
          L.clog("doubao-capture", `[douxia] ${containerInfo}: stall at ${currentItems.length} items, scrollTop=${container.scrollTop}/${container.scrollHeight}`)
          for (let w = 0; w < 10; w++) {
            container.dispatchEvent(new WheelEvent('wheel', { deltaY: 300, deltaMode: 0, bubbles: true, cancelable: true }))
            await new Promise((r) => setTimeout(r, 100))
          }
          container.scrollTop = container.scrollHeight
          container.dispatchEvent(new Event('scroll', { bubbles: true }))
          await new Promise((r) => setTimeout(r, 800))
          await expandAllSidebarSections()
          currentItems = scrapeSidebarConversations()
          if (currentItems.length > previousCount) {
            noChangeRounds = 0
            previousCount = currentItems.length
            continue
          }
        }
        if (noChangeRounds >= 8) {
          L.clog("doubao-capture", `[douxia] ${containerInfo}: no new items after ${noChangeRounds} rounds. Total: ${currentItems.length}`)
          break
        }
      } else {
        noChangeRounds = 0
        if (attempt % 5 === 0 || currentItems.length - previousCount > 5) {
          L.clog("doubao-capture", `[douxia] ${containerInfo}: scroll #${attempt} => ${currentItems.length} items (+${currentItems.length - previousCount})`)
        }
        previousCount = currentItems.length
      }
    }

    container.scrollTop = 0
  }

  L.clog("doubao-capture", '[douxia] Sidebar scrape complete. Total conversations:', currentItems.length)
  return currentItems
}

// ─── Platform group (「项目」) scraping — TODO-002 ─────────────────
//
// The importer asks which conversations live in which「项目」folder. Doubao's
// classes are obfuscated and the section may be below the fold / partially
// rendered, so every step here is best-effort: any failure returns [] (never
// throws) and the importer then leaves the stored group values untouched.

const PROJECT_SECTION_LABELS = ['项目', 'Projects', 'PROJECTS', '项目分组', 'Folders']

function groupSleep(ms: number): Promise<void> {
  return new Promise((r) => setTimeout(r, ms))
}

/** Matches a section header whose text is exactly a label (optionally + count). */
function isProjectSectionLabel(text: string): boolean {
  const t = text.replace(/\s+/g, ' ').trim()
  return PROJECT_SECTION_LABELS.some((label) => t === label || new RegExp(`^${label}\\s*\\d{1,4}$`).test(t))
}

export interface DoubaoGroupDomReadiness {
  projectLabels: number
  chatLinks: number
  folderRows: number
  scrollContainers: number
  ready: boolean
}

/**
 * TODO-040 — the page-load state alone is not enough: a hidden Doubao view can
 * expose an empty `项目` header while the virtualized sidebar renders no rows.
 * That shape is DOM_NOT_READY. A rendered folder row — or a real scrollable
 * sidebar shell that can reveal one on the bounded rescan — proves the sidebar
 * exists; if it still has no chat links the scrape can report NO_CHAT_LINKS.
 */
export function inspectDoubaoGroupDomReadiness(): DoubaoGroupDomReadiness {
  const labelCandidates = Array.from(
    document.querySelectorAll<HTMLElement>('div, span, p, h1, h2, h3, button, a')
  ).filter((el) => isProjectSectionLabel(el.textContent || ''))
    .filter((el) => el.getBoundingClientRect().left < 400)
    // A wrapper and its label both match; count the innermost label once.
    .filter((el) => !Array.from(el.children).some((child) => isProjectSectionLabel(child.textContent || '')))

  const sections = new Set<HTMLElement>()
  for (const el of labelCandidates) {
    if (el.parentElement) sections.add(el.parentElement)
  }

  let chatLinks = 0
  let folderRows = 0
  for (const section of sections) {
    chatLinks += section.querySelectorAll('a[href*="/chat/"]').length
    folderRows += section.querySelectorAll('[aria-expanded]').length
  }
  const scrollContainers = findSidebarScrollContainers().length

  return {
    projectLabels: labelCandidates.length,
    chatLinks,
    folderRows,
    scrollContainers,
    ready: labelCandidates.length > 0 && (chatLinks > 0 || folderRows > 0 || scrollContainers > 0),
  }
}

// Stop button (capture:cancel-import → capture:groups-abort): the group
// scrape runs long (expand clicks + sleeps) and must wind down promptly
// instead of clicking around in the user's sidebar after the import stopped.
let groupScrapeAbort = false

/** Wire-up from the preload's `capture:groups-abort` handler. */
export function abortGroupScrape(): void {
  groupScrapeAbort = true
}

/**
 * The「项目」section container — scrolls the sidebar to reveal it first.
 * `scrollSnapshot` (if given) records each container's scrollTop before it is
 * moved, so the caller can put the sidebar back exactly as it was.
 *
 * TODO-031: live sidebars can contain several exact「项目」labels, and the
 * shortest one is not necessarily the section holding the chat links. Every
 * candidate is now evaluated, shortest first, and a populated one wins. When
 * none is populated yet the sidebar is rescanned within the caller's existing
 * budget instead of returning an empty group list on the first pass.
 */
async function findProjectSection(
  scrollSnapshot?: Map<HTMLElement, number>,
  shouldStop: () => boolean = () => false
): Promise<HTMLElement | null> {
  const candidates = (): HTMLElement[] =>
    Array.from(
      document.querySelectorAll<HTMLElement>('div, span, p, h1, h2, h3, button, a')
    )
      .filter((el) => isProjectSectionLabel(el.textContent || ''))
      // Only a sidebar label counts — a chat/message node whose text happens
      // to be「项目」in the main pane must not be mistaken for the section.
      .filter((el) => el.getBoundingClientRect().left < 400)
      // Shortest match first = the label itself, not a wrapper containing it.
      .sort((a, b) => (a.textContent || '').length - (b.textContent || '').length)
      .map((el) => el.parentElement)
      .filter((el): el is HTMLElement => !!el)

  const hasChatLinks = (section: HTMLElement): boolean =>
    section.querySelectorAll('a[href*="/chat/"]').length > 0
  const hasRenderedRows = (section: HTMLElement): boolean =>
    section.querySelectorAll('[aria-expanded]').length > 0
  const hasRenderableShell = (): boolean => findSidebarScrollContainers().length > 0

  const query = (): HTMLElement | null => {
    const sections = candidates()
    if (sections.length === 0) return null
    // TODO-040: never fall back to an empty header in a hidden view. A real
    // scrollable sidebar shell, however, can render its rows on the bounded
    // rescan below — selecting it keeps NO_CHAT_LINKS distinct from NO_PROJECT_SECTION.
    return sections.find(hasChatLinks)
      ?? sections.find(hasRenderedRows)
      ?? (hasRenderableShell() ? sections[0] : null)
  }

  // At most four passes (one immediate + three bounded rescans). The deadline
  // and abort switch come from scrapeProjectGroups — no second budget here.
  for (let attempt = 0; attempt < 4; attempt++) {
    if (shouldStop()) return query()
    const found = query()
    if (found && (hasChatLinks(found) || hasRenderedRows(found))) return found

    for (const container of findSidebarScrollContainers()) {
      if (scrollSnapshot && !scrollSnapshot.has(container)) {
        scrollSnapshot.set(container, container.scrollTop)
      }
      container.scrollTop = container.scrollHeight
      container.dispatchEvent(new Event('scroll', { bubbles: true }))
    }
    if (attempt === 0) {
      L.clog(
        "doubao-capture",
        '[douxia] group scrape: project section has no chat links yet — rescanning the sidebar'
      )
    }
    if (shouldStop()) break
    await groupSleep(700)
  }
  return query()
}

/**
 * The folder row a chat link lives in, or null when the chat sits outside any
 * folder. Walking up from the link, the first element below `section` that is
 * collapsible (itself or a descendant carries aria-expanded) and carries a
 * name of its own is the folder row. A plain list container is never
 * collapsible and its children match first on the way up, so the container can
 * never be mistaken for a folder — that mistake would merge every folder into
 * one bogus group whose ids overwrite the real per-folder values.
 */
function folderAncestorOf(link: HTMLElement, section: HTMLElement): HTMLElement | null {
  let node = link.parentElement
  while (node && node !== section && node !== document.body) {
    const collapsible = node.matches('[aria-expanded]') || !!node.querySelector('[aria-expanded]')
    if (collapsible) {
      // Selection stays on the row's own text (as before this fix): a folder
      // whose label is not visible must still be selected here — and then be
      // dropped by the name guard — instead of the walk continuing up to the
      // folder container, which would merge every folder into one group.
      const name = rowOwnText(node)
      if (name && name.length <= 60) return node
    }
    node = node.parentElement
  }
  return null
}

/**
 * Time budget for one group scrape (ms) — comfortably below the caller's
 * 45s timeout (ipc.ts / headless.ts). When the sidebar grows faster than
 * the expand loop can click, we stop expanding and map what is already
 * visible instead of being aborted mid-scrape and losing every group (TODO-016).
 * Exported so the preload start log reports the same budget the scrape enforces.
 */
export const DEFAULT_GROUP_SCRAPE_BUDGET_MS = 32000

/**
 * TODO-037: the same best-effort scrape, but with the reason it stopped. The
 * importer uses this to tell "page not ready" / "no 项目 section" / "no chat
 * links" / timeout / cancellation apart from a genuinely empty project list.
 */
export async function scrapeProjectGroupsDetailed(opts?: { budgetMs?: number }): Promise<GroupCaptureResult> {
  const groups: { name: string; ids: string[] }[] = []
  // Default reason: the section was found but nothing could be mapped.
  let reason: GroupCaptureReason = 'NO_CHAT_LINKS'
  const done = (): GroupCaptureResult => ({
    groups,
    status: groups.length > 0 ? 'ok' : 'unavailable',
    reason: groups.length > 0 ? null : reason,
  })

  // TODO-040: prove the sidebar rendered before spending the scrape budget on
  // an empty shell. An empty `项目` header is not "a section with no chats".
  const readiness = inspectDoubaoGroupDomReadiness()
  L.clog(
    'doubao-capture',
    `[douxia] group scrape readiness: labels=${readiness.projectLabels} links=${readiness.chatLinks} folders=${readiness.folderRows} ready=${readiness.ready}`
  )
  if (readiness.projectLabels === 0 && readiness.chatLinks === 0) {
    reason = 'NO_PROJECT_SECTION'
    return done()
  }
  if (!readiness.ready) {
    reason = 'DOM_NOT_READY'
    return done()
  }

  groupScrapeAbort = false
  const budgetMs = opts?.budgetMs ?? DEFAULT_GROUP_SCRAPE_BUDGET_MS
  const deadline = Date.now() + budgetMs
  const budgetExceeded = () => Date.now() >= deadline
  // Everything this scrape changes must be undone: sidebar scroll positions
  // and the section/ folder toggles it flips open. `openedByUs` (TODO-038)
  // also holds folders it flipped open after being rendered mid-scrape —
  // those are not in `collapsedBefore`, which was taken before they existed.
  const savedScroll = new Map<HTMLElement, number>()
  const openedByUs = new Set<HTMLElement>()
  const noteScroll = (list: HTMLElement[]) => {
    for (const c of list) {
      if (c.isConnected && !savedScroll.has(c)) savedScroll.set(c, c.scrollTop)
    }
  }
  noteScroll(findSidebarScrollContainers())
  const collapsedBefore = Array.from(
    document.querySelectorAll<HTMLElement>('[aria-expanded="false"]')
  ).filter((el) => {
    const rect = el.getBoundingClientRect()
    return rect.left < 400 && rect.width < 600
  })
  try {
    // Budget feeds the expand predicate: clicks stop converging before the
    // caller's 45s timeout can abort the whole scrape.
    await expandAllSidebarSections(() => groupScrapeAbort || budgetExceeded())
    noteScroll(findSidebarScrollContainers())
    const section = await findProjectSection(
      savedScroll,
      () => groupScrapeAbort || budgetExceeded()
    )
    if (groupScrapeAbort) {
      reason = 'CANCELLED'
      return done()
    }
    if (!section) {
      reason = 'NO_PROJECT_SECTION'
      L.clog("doubao-capture", '[douxia] group scrape:「项目」section not found')
      return done()
    }

    // ── TODO-038: iterative expand / scroll / map rounds ──────────────────
    // The sidebar is virtualized: only the folders currently in view exist in
    // the DOM, so ONE expand + ONE mapping pass misses folders below the fold
    // (the 2026-11-30 capture clicked 展开更多项目 once and still saw six of
    // seven folders — 文学 never rendered, so its conversations stayed NULL).
    // Each round maps what is rendered, clicks the section's 展开更多/more
    // buttons and every collapsed child folder, then sweeps the scrollable
    // containers — mapping at every rendered window — accumulating first-wins.
    // The loop stops when two consecutive rounds add no new IDs, or the 32s
    // budget / abort fires first (never the caller's 45s IPC timeout).
    const byName = new Map<string, string[]>()
    const seen = new Set<string>()
    const rejected = new Set<string>()

    // Map every visible chat to its folder. Chats outside any folder stay
    // ungrouped, and a name that is still a scrape artifact (duplicated label,
    // sidebar chrome, a date header, or a merged container's interior count
    // "Daily-Tool 3 IndieDev-Project") is dropped — writing nothing beats
    // writing a wrong group that overwrites the real per-folder values.
    const mapVisibleChats = (): number => {
      let added = 0
      section.querySelectorAll('a[href*="/chat/"]').forEach((link) => {
        const match = (link.getAttribute('href') || '').match(/\/chat\/(\d+)/)
        if (!match || seen.has(match[1])) return
        const folder = folderAncestorOf(link as HTMLElement, section)
        if (!folder) return
        const raw = folderRowName(folder)
        if (!isPlausibleGroupName(raw)) {
          rejected.add(raw || '(empty)')
          return
        }
        seen.add(match[1])
        added++
        const ids = byName.get(raw)
        if (ids) ids.push(match[1])
        else byName.set(raw, [match[1]])
      })
      return added
    }

    // 「展开更多项目」 and friends. Only button-like or more/expand-classed
    // nodes inside the section are clicked (never chat links or their
    // descendants — clicking those would navigate the user's page), and the
    // round is bounded like the bulk sidebar expansion (TODO-016).
    const expandProjectMore = async (): Promise<void> => {
      const candidates = Array.from(
        section.querySelectorAll<HTMLElement>(
          'button, [role="button"], [class*="more"], [class*="expand"]'
        )
      )
        .filter((el) => {
          if (el.closest('a[href*="/chat/"]')) return false
          const text = (el.textContent || '').trim()
          if (!text || text.length > 30) return false
          return /展开|更多|加载|more|load|expand/i.test(text)
        })
        .slice(0, 10)
      for (const el of candidates) {
        if (groupScrapeAbort || budgetExceeded()) return
        try {
          el.click()
        } catch {
          continue
        }
        await groupSleep(300)
      }
    }

    // Folders the bulk expand missed (still collapsed inside the section).
    const expandCollapsedFolders = async (): Promise<void> => {
      const collapsed = Array.from(
        section.querySelectorAll<HTMLElement>('[aria-expanded="false"]')
      ).slice(0, 30)
      for (const el of collapsed) {
        if (groupScrapeAbort || budgetExceeded()) return
        if (el.getAttribute('aria-expanded') !== 'false') continue
        try {
          el.click()
          openedByUs.add(el)
        } catch {
          continue
        }
        await groupSleep(300)
      }
    }

    // Sweep the scrollable containers around the section (the virtualized
    // sidebar and any section-level scroller), mapping at every rendered
    // window so folders unrendered at one position are already captured.
    const sweepAndMap = async (): Promise<number> => {
      let added = 0
      const containers = findSidebarScrollContainers().filter(
        (c) => c.contains(section) || section.contains(c)
      )
      for (const container of containers) {
        if (groupScrapeAbort || budgetExceeded()) return added
        noteScroll([container])
        const scrollable = container.scrollHeight - container.clientHeight
        if (scrollable <= 20) continue
        const step = Math.max(1, container.clientHeight * 0.6)
        const steps = Math.min(20, Math.ceil(scrollable / step))
        for (let i = 1; i <= steps; i++) {
          if (groupScrapeAbort || budgetExceeded()) return added
          container.scrollTop = scrollable * (i / steps)
          container.dispatchEvent(new Event('scroll', { bubbles: true }))
          await groupSleep(150)
          added += mapVisibleChats()
        }
      }
      return added
    }

    let stableRounds = 0
    let round = 0
    for (;;) {
      round++
      if (groupScrapeAbort) {
        reason = 'CANCELLED'
        return done()
      }
      await expandProjectMore()
      await expandCollapsedFolders()
      // An abort during the expand round discards everything: a cancelled
      // capture plans no mapping, exactly like the pre-TODO-038 scrape.
      if (groupScrapeAbort) {
        reason = 'CANCELLED'
        return done()
      }
      let added = mapVisibleChats()
      added += await sweepAndMap()
      // One line per round, not per row (contract §6.2).
      L.clog(
        "doubao-capture",
        `[douxia] group scrape round ${round}: +${added} conversations (${seen.size} total, ${byName.size} folders)`
      )
      if (added === 0) {
        stableRounds++
        if (stableRounds >= 2) break
      } else {
        stableRounds = 0
      }
      if (groupScrapeAbort) {
        reason = 'CANCELLED'
        return done()
      }
      // Budget exhaustion is not an abort: the folders already mapped are kept
      // — partial groups beat an empty result — and leave an anchor for the
      // next diagnosis (TODO-016). An empty section is still NO_CHAT_LINKS,
      // not a timeout: the old scrape reported the same reason when the
      // section simply held nothing to map.
      if (budgetExceeded()) {
        if (section.querySelectorAll('a[href*="/chat/"]').length > 0) {
          reason = 'TIMEOUT'
        }
        L.clogWarn(
          "doubao-capture",
          `[douxia] group scrape budget: ${budgetMs}ms exhausted — mapping the already-visible folders instead of returning nothing`
        )
        break
      }
    }

    // One line per scrape, not per row (contract §6.2): the raw values are the
    // evidence needed when doubao changes its folder markup again.
    if (rejected.size > 0) {
      L.clogWarn(
        "doubao-capture",
        `[douxia] group scrape: ${rejected.size} folder name(s) rejected by guard, group(s) skipped: ${Array.from(rejected).join(' | ')}`
      )
    }
    for (const [name, ids] of byName) groups.push({ name, ids })
    L.clog(
      "doubao-capture",
      `[douxia] group scrape: section found, ${byName.size} folders, ${seen.size} conversations mapped`
    )
  } catch (err) {
    L.clogError("doubao-capture", '[douxia] group scrape error:', err)
  } finally {
    // Re-collapse what this scrape expanded (the nodes it saw when collapsed,
    // plus folders it opened itself after being rendered mid-scrape).
    for (const el of [...collapsedBefore, ...openedByUs]) {
      if (el.isConnected && el.getAttribute('aria-expanded') === 'true') {
        try {
          el.click()
        } catch {
          /* ignore */
        }
      }
    }
    // findProjectSection and the sweep may have touched containers created or
    // discovered after the first snapshot — record those too, then restore
    // every known position.
    noteScroll(findSidebarScrollContainers())
    savedScroll.forEach((top, el) => {
      if (el.isConnected) el.scrollTop = top
    })
  }
  const total = groups.reduce((n, g) => n + g.ids.length, 0)
  L.clog("doubao-capture", `[douxia] group scrape done: ${groups.length} groups, ${total} conversations`)
  return done()
}

/** Backward-compatible array view used by the CLI and existing scrape tests. */
export async function scrapeProjectGroups(opts?: { budgetMs?: number }): Promise<{ name: string; ids: string[] }[]> {
  return (await scrapeProjectGroupsDetailed(opts)).groups
}
