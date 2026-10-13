/**
 * Yuanbao page-side extraction (moved verbatim from
 * src/preload/yuanbao-capture.ts) — TODO-003 capture decoupling.
 *
 * Shared by the GUI preload (IPC glue) and the CLI headless import, so both
 * run the exact same DOM logic. Pure text/DOM only: no Electron, no Node
 * built-ins. Nothing touches the DOM at module scope — callers must run in a
 * browser context (preload or injected page bundle).
 */
import * as L from './logger'
import { collectAttachmentsFromDom, type AttachmentCandidate } from './message-attachments'

/**
 * Extract conversation messages from the current yuanbao chat page.
 * Image/video nodes inside a bubble become attachment candidates (TODO-001).
 */
export function extractMessagesFromDOM(): { role: string; content: string; attachments: AttachmentCandidate[] }[] {
  const messages: { role: string; content: string; attachments: AttachmentCandidate[] }[] = []

  // Primary: look inside .agent-chat__list
  const chatList = document.querySelector('.agent-chat__list')
  if (chatList) {
    // Find all list item wrappers
    const items = chatList.querySelectorAll('.agent-chat__list__item')
    if (items.length > 0) {
      for (const item of items) {
        const bubble = item.querySelector('.agent-chat__bubble')
        if (!bubble) continue
        const contentEl = bubble.querySelector('.agent-chat__bubble__content')
        const text = (contentEl?.textContent || '').trim()
        const attachments = collectAttachmentsFromDom(contentEl ?? bubble, text)
        if (text.length < 2 && attachments.length === 0) continue

        const role = bubble.classList.contains('agent-chat__bubble--human')
          ? 'user'
          : 'assistant'
        messages.push({ role, content: text.slice(0, 30000), attachments })
      }
      if (messages.length > 0) return messages
    }

    // Fallback: look for bubbles directly in the list
    const bubbles = chatList.querySelectorAll('.agent-chat__bubble')
    for (const bubble of bubbles) {
      const contentEl = bubble.querySelector('.agent-chat__bubble__content')
      const text = (contentEl?.textContent || '').trim()
      const attachments = collectAttachmentsFromDom(contentEl ?? bubble, text)
      if (text.length < 2 && attachments.length === 0) continue

      const role = bubble.classList.contains('agent-chat__bubble--human')
        ? 'user'
        : 'assistant'
      messages.push({ role, content: text.slice(0, 30000), attachments })
    }
    if (messages.length > 0) return messages
  }

  // Fallback: broader search in the content area
  const contentArea = document.querySelector('.agent-dialogue__content--common__content')
  if (contentArea) {
    // Skip homepage/greeting content
    const homepage = contentArea.querySelector('[class*="homepage"]')
    if (homepage) return messages

    const allBubbles = contentArea.querySelectorAll('.agent-chat__bubble')
    for (const bubble of allBubbles) {
      const contentEl = bubble.querySelector('.agent-chat__bubble__content')
      const text = (contentEl?.textContent || '').trim()
      const attachments = collectAttachmentsFromDom(contentEl ?? bubble, text)
      if (text.length < 2 && attachments.length === 0) continue

      const role = bubble.classList.contains('agent-chat__bubble--human')
        ? 'user'
        : 'assistant'
      messages.push({ role, content: text.slice(0, 30000), attachments })
    }
  }

  return messages
}

/**
 * Extract conversation ID from current URL.
 * URL pattern: /chat/{agentId}/{conversationId}
 */
export function extractConversationId(): string {
  const url = window.location.href
  // Primary: two-segment pattern /chat/{agentId}/{conversationId}
  const m = url.match(/\/chat\/[a-zA-Z0-9_-]+\/([a-zA-Z0-9_-]+)/)
  if (m) return m[1]
  // Fallback: single-segment /chat/{id}
  const m2 = url.match(/\/chat\/([a-zA-Z0-9_-]+)\/?$/)
  if (m2) return m2[1]
  return ''
}

/**
 * Extract conversation title from the page.
 */
export function extractTitle(): string {
  // Strategy 1: Header name element
  const headerName = document.querySelector('.agent-dialogue__content--common__header__name')
  if (headerName?.textContent?.trim()) return headerName.textContent.trim()

  // Strategy 2: Document title
  const docTitle = document.title || ''
  const separators = ['-', '–', '—', '|', '·']
  for (const sep of separators) {
    const idx = docTitle.lastIndexOf(` ${sep} `)
    if (idx > 0) {
      const candidate = docTitle.substring(0, idx).trim()
      if (candidate.length > 0 && candidate.length < 100) return candidate
    }
  }
  // Try without space around separator
  for (const sep of separators) {
    const idx = docTitle.indexOf(sep)
    if (idx > 0) {
      const candidate = docTitle.substring(0, idx).trim()
      if (candidate.length > 0 && candidate.length < 100) return candidate
    }
  }

  // Strategy 3: First user message as title
  const msgs = extractMessagesFromDOM()
  const firstUser = msgs.find(m => m.role === 'user')
  if (firstUser) return firstUser.content.substring(0, 50)

  return '未命名对话'
}

/**
 * Full page scrape.
 */
export function scrapeCurrentConversation(): {
  id: string; title: string; url: string; messages: { role: string; content: string; attachments: AttachmentCandidate[] }[]
} | null {
  const id = extractConversationId()
  if (!id) return null

  const messages = extractMessagesFromDOM()
  if (messages.length === 0) return null

  return {
    id,
    title: extractTitle(),
    url: window.location.href,
    messages
  }
}

/**
 * Scrape the sidebar conversation list.
 * Yuanbao uses data-item-id attributes on .yb-recent-conv-list__item-name elements.
 */
export function scrapeSidebarConversations(): { id: string; title: string }[] {
  const seen = new Set<string>()
  const items: { id: string; title: string }[] = []

  function addItem(id: string, title: string): void {
    if (!id || id === 'new' || id === 'search' || id.length < 2) return
    const trimmed = title.trim()
    if (!trimmed || trimmed.length > 200) return
    if (/^https?:\/\//.test(trimmed)) return
    // Filter out group headers and non-conversation labels
    const nonConvTexts = ['今天', '昨天', '本周', '本月', '7天内', '30天内',
      'Today', 'Yesterday', 'This Week', 'This Month',
      '置顶', 'Pinned', '收藏', 'Favorites',
      '更多', 'More', '加载更多', 'Load More',
      '搜索', 'Search', '新建对话', 'New Chat',
      'Chat', 'Group', 'All Collections', 'Yuanbao']
    if (nonConvTexts.some(t => trimmed === t)) return
    if (seen.has(id)) return
    seen.add(id)
    items.push({ id, title: trimmed })
  }

  // Primary: extract from .yb-recent-conv-list__item-name with data-item-id
  const itemNameEls = document.querySelectorAll('.yb-recent-conv-list__item-name')
  for (const el of itemNameEls) {
    const id = el.getAttribute('data-item-id') || ''
    const name = el.getAttribute('data-item-name') || el.textContent?.trim() || ''
    if (id) {
      addItem(id, name)
    }
  }

  // Fallback: try React Fiber on .yb-recent-conv-list__item elements
  if (items.length === 0) {
    const convItems = document.querySelectorAll('.yb-recent-conv-list__item')
    for (const el of convItems) {
      const htmlEl = el as HTMLElement
      const fiberKey = Object.keys(htmlEl).find(k => k.startsWith('__reactFiber'))
      if (fiberKey) {
        try {
          let fiber = (htmlEl as any)[fiberKey]
          for (let d = 0; d < 15 && fiber; d++) {
            if (fiber.memoizedProps) {
              const props = fiber.memoizedProps
              const conv = props.conversation || props.item || props.data || props
              if (conv?.conversation_id) { addItem(String(conv.conversation_id), conv.title || conv.name || ''); break }
              if (conv?.id && typeof conv.id === 'string' && conv.id.length > 5) { addItem(conv.id, conv.title || conv.name || ''); break }
              if (conv?.cid) { addItem(String(conv.cid), conv.title || conv.name || ''); break }
            }
            fiber = fiber.return
          }
        } catch { /* ignore */ }
      }
    }
  }

  // Fallback: any element with data-item-id
  if (items.length === 0) {
    document.querySelectorAll('[data-item-id]').forEach(el => {
      const id = el.getAttribute('data-item-id') || ''
      const name = el.getAttribute('data-item-name') || (el.textContent || '').trim()
      if (id) addItem(id, name.substring(0, 50))
    })
  }

  return items
}

/**
 * Find scrollable containers in the sidebar.
 */
export function findSidebarScrollContainers(): HTMLElement[] {
  const containers: HTMLElement[] = []
  const seen = new Set<HTMLElement>()

  // Primary: .yb-nav__content
  const navContent = document.querySelector('.yb-nav__content')
  if (navContent) {
    const htmlNav = navContent as HTMLElement
    if (htmlNav.scrollHeight > htmlNav.clientHeight + 20) {
      seen.add(htmlNav)
      containers.push(htmlNav)
    }
    for (const child of navContent.children) {
      const htmlChild = child as HTMLElement
      if (!seen.has(htmlChild) && htmlChild.scrollHeight > htmlChild.clientHeight + 20) {
        seen.add(htmlChild)
        containers.push(htmlChild)
      }
    }
  }

  // Fallback: any scrollable div on the left side
  for (const div of document.querySelectorAll('div')) {
    const htmlDiv = div as HTMLElement
    if (seen.has(htmlDiv)) continue
    const rect = htmlDiv.getBoundingClientRect()
    const style = window.getComputedStyle(htmlDiv)
    if (
      rect.left < 350 && rect.width > 50 && rect.width < 500 &&
      rect.height > 100 &&
      htmlDiv.scrollHeight > htmlDiv.clientHeight + 30 &&
      (style.overflowY === 'auto' || style.overflowY === 'scroll' || style.overflowY === 'overlay')
    ) {
      seen.add(htmlDiv)
      containers.push(htmlDiv)
    }
  }

  return containers
}

/**
 * Expand collapsed sections in the sidebar.
 */
export async function expandAllSidebarSections(): Promise<void> {
  const expandSelectors = [
    '[class*="expand"]', '[class*="collapse"]', '[class*="toggle"]',
    '[class*="fold"]', '[aria-expanded="false"]', '[data-expanded="false"]'
  ]

  // Never-click elements (2026-10 "new-framework" sidebar, TODO-015): the
  // generic selectors above hit stateful controls whose click TOGGLES them
  // away instead of revealing hidden items:
  //   - `--expanded` group headers match [class*="expand"] — clicking one
  //     folds the inline Group conversations mid-capture.
  //   - .yb-common-nav__trigger matches [class*="fold"] (data-desc=fold,
  //     "Hide Sidebar") — clicking it hides the whole sidebar; the search /
  //     temporary-chat triggers share the class and are likewise useless here.
  const neverClickClassTokens = [
    'yb-projects-section__item--expanded',
    'yb-common-nav__trigger'
  ]

  for (const selector of expandSelectors) {
    try {
      for (const el of document.querySelectorAll(selector)) {
        const htmlEl = el as HTMLElement
        const cls = typeof htmlEl.className === 'string' ? htmlEl.className : ''
        if (neverClickClassTokens.some((t) => cls.includes(t))) continue
        const rect = htmlEl.getBoundingClientRect()
        if (rect.left < 350 && rect.width < 500) {
          htmlEl.click()
          await new Promise((r) => setTimeout(r, 300))
        }
      }
    } catch { /* ignore */ }
  }
}

/**
 * Scrape conversations from group/project sections in the sidebar.
 *
 * New framework (2026-10 sidebar redesign, TODO-015): groups and their
 * conversations are inlined in the sidebar — group headers are
 * `.yb-projects-section__item--expanded`, conversations are sibling
 * `.yb-projects-section__item--child` rows. Conversation IDs are NOT in DOM
 * attributes; they live in React Fiber: walking up from a header reaches the
 * component whose memoizedProps carry `item.name` (group name) and
 * `sessions[]` (full conversation objects with `id` + `title`). No clicks.
 *
 * Legacy DOM (pre-redesign): groups are `.yb-project-list__item`; clicking one
 * navigates to the group page whose conversations render as
 * `.yb-project-chat-item`. Kept as a fallback for old DOM / rollback safety.
 *
 * Contract (TODO-002, unchanged): `{ items, projectGroups: {name,start,count} }`
 * with group items first — ipc.ts and cli/headless.ts index into this order.
 */
export async function scrapeGroupConversations(): Promise<{ items: { id: string; title: string }[]; projectGroups: { name: string; start: number; count: number }[] }> {
  const items: { id: string; title: string }[] = []
  const seen = new Set<string>()
  const projectGroups: { name: string; start: number; count: number }[] = []

  // ── New framework: inline groups + Fiber sessions[] ──────────────────────
  const groupHeaders = document.querySelectorAll('.yb-projects-section__item--expanded')
  if (groupHeaders.length > 0) {
    for (const headerEl of groupHeaders) {
      const htmlHeader = headerEl as HTMLElement
      const domName = headerEl.querySelector('.yb-projects-section__item-name')?.textContent?.trim() || ''
      let projectName = domName.substring(0, 50)

      let sessions: unknown[] | null = null
      const fiberKey = Object.keys(htmlHeader).find(k => k.startsWith('__reactFiber'))
      if (fiberKey) {
        try {
          let fiber = (htmlHeader as any)[fiberKey]
          for (let d = 0; d < 15 && fiber; d++) {
            const props = fiber.memoizedProps
            if (props?.item && Array.isArray(props.sessions)) {
              if (!projectName) projectName = String(props.item.name || '').substring(0, 50)
              sessions = props.sessions
              break
            }
            fiber = fiber.return
          }
        } catch { /* ignore */ }
      }

      const groupStart = items.length
      let groupCount = 0
      if (sessions) {
        for (const s of sessions) {
          const conv = s as { id?: unknown; title?: unknown; sessionTitle?: unknown }
          const id = conv && conv.id ? String(conv.id) : ''
          const title = conv ? String(conv.title || conv.sessionTitle || '') : ''
          if (id && title && !seen.has(id)) {
            seen.add(id)
            items.push({ id, title: title.substring(0, 200) })
            groupCount++
          }
        }
      }

      if (groupCount > 0) {
        projectGroups.push({ name: projectName, start: groupStart, count: groupCount })
        L.clog("yuanbao-capture", '[yuanbao-capture] Group (inline):', projectName, '->', groupCount, 'conversations')
      }
    }

    L.clog("yuanbao-capture", '[yuanbao-capture] Group scraping (inline) found', items.length, 'conversations in', projectGroups.length, 'groups')
    if (projectGroups.length > 0) return { items, projectGroups }
    // Headers found but no sessions extracted — fall through to legacy path,
    // then WARN below if still nothing (silent-regression anchor, TODO-015).
  }

  const projectItems = document.querySelectorAll('.yb-project-list__item')
  L.clog("yuanbao-capture", '[yuanbao-capture] Found', projectItems.length, 'project items')

  for (const projectEl of projectItems) {
    const htmlProject = projectEl as HTMLElement
    const projectName = projectEl.textContent?.trim().substring(0, 50) || ''
    L.clog("yuanbao-capture", '[yuanbao-capture] Clicking project:', projectName)

    // Click to expand the group
    htmlProject.click()
    await new Promise((r) => setTimeout(r, 1500))

    // Log current URL after clicking
    L.clog("yuanbao-capture", '[yuanbao-capture] After click, URL:', window.location.href)

    // Wait for project page to render
    await new Promise((r) => setTimeout(r, 1500))

    // Project page uses .yb-project-chat-item elements for conversations
    const chatItems = document.querySelectorAll('.yb-project-chat-item')
    L.clog("yuanbao-capture", '[yuanbao-capture] Found', chatItems.length, 'yb-project-chat-item elements')

    const groupStart = items.length
    let groupCount = 0

    for (const chatItem of chatItems) {
      const titleEl = chatItem.querySelector('.yb-project-chat-item-title')
      const title = titleEl?.textContent?.trim() || ''

      // Conversation ID is in the element's id attribute
      let id = chatItem.id || ''

      // Fallback: try data attributes
      if (!id) {
        id = chatItem.getAttribute('data-item-id') ||
             chatItem.getAttribute('data-id') || ''
      }

      if (id && title && !seen.has(id)) {
        seen.add(id)
        items.push({ id, title: title.substring(0, 200) })
        groupCount++
        L.clog("yuanbao-capture", '[yuanbao-capture]   Found group conv:', title, '->', id)
      }
    }

    if (groupCount > 0) {
      projectGroups.push({ name: projectName, start: groupStart, count: groupCount })
    }
  }

  L.clog("yuanbao-capture", '[yuanbao-capture] Group scraping found', items.length, 'conversations in', projectGroups.length, 'groups')

  // Silent-regression anchor (TODO-015): the Group section is visibly present
  // but neither selector set extracted anything — the vendor very likely
  // redesigned the sidebar DOM again. Surface it loudly instead of failing
  // silently with an empty group list.
  if (items.length === 0 && document.querySelector('.yb-projects-section')) {
    L.clogWarn("yuanbao-capture", '[yuanbao-capture] WARN: Group section exists but 0 groups extracted (inline Fiber path and legacy .yb-project-list__item path both matched nothing) — sidebar DOM may have changed again')
  }

  return { items, projectGroups }
}

/**
 * Scroll sidebar to load all lazy items.
 */
export async function scrollAndScrapeSidebar(): Promise<{ id: string; title: string }[]> {
  L.clog("yuanbao-capture", '[yuanbao-capture] Starting sidebar scrape...')

  await expandAllSidebarSections()
  await new Promise((r) => setTimeout(r, 1000))

  let currentItems = scrapeSidebarConversations()
  L.clog("yuanbao-capture", '[yuanbao-capture] Chat section:', currentItems.length, 'conversations')

  // Also scrape group/project conversations
  const groupResult = await scrapeGroupConversations()
  const groupItems = groupResult.items
  L.clog("yuanbao-capture", '[yuanbao-capture] Group sections:', groupItems.length, 'conversations in', groupResult.projectGroups.length, 'groups')

  // Merge: group items first (they have their own IDs), then chat items
  const allItems = [...groupItems]
  const groupIds = new Set(groupItems.map(i => i.id))
  for (const item of currentItems) {
    if (!groupIds.has(item.id)) {
      allItems.push(item)
    }
  }

  const scrollContainers = findSidebarScrollContainers()
  L.clog("yuanbao-capture", '[yuanbao-capture] Found', scrollContainers.length, 'scrollable containers')

  if (scrollContainers.length === 0) return { items: allItems, projectGroups: groupResult.projectGroups } as any

  for (const container of scrollContainers) {
    let previousCount = allItems.length
    let noChangeRounds = 0

    for (let attempt = 0; attempt < 200; attempt++) {
      container.dispatchEvent(new WheelEvent('wheel', {
        deltaY: 300, deltaMode: 0, bubbles: true, cancelable: true
      }))
      container.scrollTop += container.clientHeight * 0.7
      container.dispatchEvent(new Event('scroll', { bubbles: true }))

      if (attempt % 10 === 9) {
        container.scrollTop = container.scrollHeight
        await expandAllSidebarSections()
      }

      await new Promise((r) => setTimeout(r, 400))
      const newChatItems = scrapeSidebarConversations()
      // Merge new chat items with existing
      const existingIds = new Set(allItems.map(i => i.id))
      for (const item of newChatItems) {
        if (!existingIds.has(item.id)) {
          allItems.push(item)
          existingIds.add(item.id)
        }
      }

      if (allItems.length === previousCount) {
        noChangeRounds++
        if (noChangeRounds >= 5) break
      } else {
        noChangeRounds = 0
        previousCount = allItems.length
      }
    }

    container.scrollTop = 0
  }

  L.clog("yuanbao-capture", '[yuanbao-capture] Sidebar scrape done:', allItems.length)
  return { items: allItems, projectGroups: groupResult.projectGroups } as any
}
