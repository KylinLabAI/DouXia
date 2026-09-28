import * as L from "../shared/logger";
import { collectAttachmentsFromDom, type AttachmentCandidate } from "../shared/message-attachments";
import { ipcRenderer } from 'electron'

// Bridge preload logs to the main-process L0 file sink (contract §6.6).
L.setForwarder((rec) => {
  try {
    ipcRenderer.send('log:forward', rec)
  } catch {
    /* never break capture flow */
  }
})

/**
 * Yuanbao (腾讯元宝) BrowserView preload script.
 *
 * Platform structure (analyzed from yuanbao.tencent.com):
 * - Next.js SPA with TDesign components
 * - Sidebar: .yb-recent-conv-list > .yb-recent-conv-list__item > .yb-recent-conv-list__item-name[data-item-id]
 * - Chat: .agent-chat__list > items with .agent-chat__bubble--human / .agent-chat__bubble--ai
 * - Message content: .agent-chat__bubble__content
 * - Title: .agent-dialogue__content--common__header__name
 * - URL: /chat/{agentId}/{conversationId}
 */

// ── DOM Scraping Utilities ──────────────────────────

/**
 * Extract conversation messages from the current yuanbao chat page.
 * Image/video nodes inside a bubble become attachment candidates (TODO-001).
 */
function extractMessagesFromDOM(): { role: string; content: string; attachments: AttachmentCandidate[] }[] {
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
function extractConversationId(): string {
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
function extractTitle(): string {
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
function scrapeCurrentConversation(): {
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

// ─── IPC Communication ──────────────────────────────

ipcRenderer.on('capture:do-scrape', () => {
  L.clog("yuanbao-capture", '[yuanbao-capture] capture:do-scrape received, scraping...')
  const result = scrapeCurrentConversation()
  L.clog("yuanbao-capture", '[yuanbao-capture] scrape result:', result ? `${result.messages.length} msgs, title="${result.title}"` : 'null')
  ipcRenderer.send('capture:scrape-result', result)
})

// Handle request for intercepted/scraped messages (used by import flow)
ipcRenderer.on('capture:get-intercepted-messages', (_e, sessionId: string) => {
  L.clog("yuanbao-capture", '[yuanbao-capture] capture:get-intercepted-messages received for session:', sessionId)
  const result = scrapeCurrentConversation()
  const messages = result?.messages || []
  L.clog("yuanbao-capture", '[yuanbao-capture] Returning', messages.length, 'messages for', sessionId)
  ipcRenderer.send('capture:intercepted-messages-result', { sessionId, messages })
})

// ─── Auto Capture ───────────────────────────────────

let lastUrl = ''
let lastMessageCount = 0
let autoCaptureTimer: ReturnType<typeof setInterval> | null = null

function startAutoCapture(): void {
  if (autoCaptureTimer) return
  autoCaptureTimer = setInterval(() => {
    const currentUrl = window.location.href
    if (!currentUrl.includes('/chat/')) return

    const result = scrapeCurrentConversation()
    if (!result || result.messages.length === 0) return

    if (currentUrl !== lastUrl || result.messages.length > lastMessageCount) {
      lastUrl = currentUrl
      lastMessageCount = result.messages.length
      ipcRenderer.send('capture:auto-captured', { ...result, vendor: 'yuanbao' })
    }
  }, 5000)
}

function stopAutoCapture(): void {
  if (autoCaptureTimer) {
    clearInterval(autoCaptureTimer)
    autoCaptureTimer = null
  }
}

ipcRenderer.on('capture:set-auto', (_e, enabled: boolean) => {
  if (enabled) startAutoCapture()
  else stopAutoCapture()
})

// ─── API Interception ───────────────────────────────

const originalFetch = window.fetch
window.fetch = async function (...args: Parameters<typeof fetch>): Promise<Response> {
  const response = await originalFetch.apply(this, args)
  const url = typeof args[0] === 'string' ? args[0] : (args[0] as Request).url

  try {
    if (
      url.includes('/api/') ||
      url.includes('/chat/') ||
      url.includes('/conversation') ||
      url.includes('/message') ||
      url.includes('/session') ||
      url.includes('/conv/')
    ) {
      const cloned = response.clone()
      const contentType = cloned.headers.get('content-type') || ''

      if (contentType.includes('json')) {
        const data = await cloned.json()

        const isListResponse = Array.isArray(data?.data) ||
          Array.isArray(data?.conversations) ||
          Array.isArray(data?.items) ||
          Array.isArray(data?.list) ||
          Array.isArray(data?.conversationList) ||
          (data?.data && typeof data.data === 'object' &&
            Object.values(data.data).some((v: unknown) => Array.isArray(v)))

        ipcRenderer.send('capture:api-intercepted', {
          url,
          method: typeof args[0] === 'string' ? (args[1]?.method || 'GET') : (args[0] as Request).method,
          dataKeys: Object.keys(data || {}),
          isList: isListResponse,
          fullData: isListResponse ? data : undefined,
          timestamp: Date.now()
        })
      }
    }
  } catch {
    // Never break the page
  }

  return response
}

// ─── Sidebar Conversation List ─────────────────────

/**
 * Scrape the sidebar conversation list.
 * Yuanbao uses data-item-id attributes on .yb-recent-conv-list__item-name elements.
 */
function scrapeSidebarConversations(): { id: string; title: string }[] {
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
function findSidebarScrollContainers(): HTMLElement[] {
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
async function expandAllSidebarSections(): Promise<void> {
  const expandSelectors = [
    '[class*="expand"]', '[class*="collapse"]', '[class*="toggle"]',
    '[class*="fold"]', '[aria-expanded="false"]', '[data-expanded="false"]'
  ]

  for (const selector of expandSelectors) {
    try {
      for (const el of document.querySelectorAll(selector)) {
        const htmlEl = el as HTMLElement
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
 * Groups are in .yb-project-list__item elements. Clicking a group expands it
 * to reveal its conversations.
 */
async function scrapeGroupConversations(): Promise<{ items: { id: string; title: string }[]; projectGroups: { name: string; start: number; count: number }[] }> {
  const items: { id: string; title: string }[] = []
  const seen = new Set<string>()
  const projectGroups: { name: string; start: number; count: number }[] = []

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
  return { items, projectGroups }
}

/**
 * Scroll sidebar to load all lazy items.
 */
async function scrollAndScrapeSidebar(): Promise<{ id: string; title: string }[]> {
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

ipcRenderer.on('capture:list-sidebar', async () => {
  try {
    const result = await scrollAndScrapeSidebar()
    ipcRenderer.send('capture:sidebar-result', result)
  } catch (err) {
    L.clogError("yuanbao-capture", '[yuanbao-capture] sidebar error:', err)
    ipcRenderer.send('capture:sidebar-result', { items: [], projectGroups: [] })
  }
})

L.clog("yuanbao-capture", '[yuanbao-capture] Preload script loaded')
