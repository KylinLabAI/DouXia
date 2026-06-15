import { ipcRenderer } from 'electron'

/**
 * Yuanbao (腾讯元宝) BrowserView preload script.
 *
 * Yuanbao is a Next.js SPA with TDesign components.
 * Key structural differences from Doubao:
 * - No <a> links for sidebar conversations — uses React click handlers
 * - Sidebar conversation list: .yb-tencent-yuanbao-list > children
 * - Chat messages: .agent-dialogue__content--common__content area
 * - URL pattern: /chat/{alphanumeric_id}
 */

// ─── DOM Scraping Utilities ──────────────────────────

/**
 * Extract conversation messages from the current yuanbao chat page.
 */
function extractMessagesFromDOM(): { role: string; content: string }[] {
  const messages: { role: string; content: string }[] = []

  // ═══ Primary: Look inside the main chat content area ═══
  const contentArea = document.querySelector('.agent-dialogue__content--common__content')
  if (contentArea) {
    // Skip homepage/greeting content — only capture actual conversation
    const homepage = contentArea.querySelector('[class*="homepage"]')
    const greeting = contentArea.querySelector('[class*="greeting"], [class*="landing"], [class*="welcome"]')
    const suggestionList = contentArea.querySelector('[class*="suggestion"], [class*="recommend"]')

    // Get direct children or message containers
    const msgSelectors = [
      '[class*="message"]',
      '[class*="chat-item"]',
      '[class*="bubble"]',
      '[class*="turn"]',
      '[class*="dialogue-item"]',
      '[class*="speech"]',
      '[class*="conversation-item"]'
    ]

    let msgElements: Element[] = []
    for (const sel of msgSelectors) {
      const els = contentArea.querySelectorAll(sel)
      // Filter out elements inside homepage skeletons
      const filtered = Array.from(els).filter(el =>
        !homepage?.contains(el) && !greeting?.contains(el) && !suggestionList?.contains(el)
      )
      if (filtered.length >= 2) {
        msgElements = filtered
        break
      }
    }

    if (msgElements.length >= 2) {
      for (const el of msgElements) {
        const htmlEl = el as HTMLElement
        const rect = htmlEl.getBoundingClientRect()
        if (rect.width < 10 || rect.height < 5) continue
        const text = (htmlEl.textContent || '').trim()
        if (text.length < 2) continue

        const role = detectMessageRole(htmlEl)
        messages.push({ role, content: text.slice(0, 30000) })
      }
    }

    // ═══ Fallback: look at direct children pattern ═══
    if (messages.length === 0) {
      const children = contentArea.children
      const candidates: { el: HTMLElement; text: string }[] = []

      console.log(`[yuanbao-capture] msgArea has ${children.length} direct children, scraping...`)
      for (let ci = 0; ci < children.length; ci++) {
        const child = children[ci] as HTMLElement
        const rect = child.getBoundingClientRect()
        const text = (child.textContent || '').trim()
        const cls = (child.className || '').toString().substring(0, 80)

        // Log for debugging
        if (text.length > 0) {
          console.log(`[yuanbao-capture]   child[${ci}]: cls="${cls}" text="${text.substring(0,60)}" rect=${Math.round(rect.width)}x${Math.round(rect.height)}`)
        }

        // Filter out skeletons, homepage, empty containers
        if (rect.width < 100 || rect.height < 10) continue
        if (text.length < 10) continue
        if (child.querySelector('[class*="skeleton"]')) continue
        if (cls.includes('homepage')) continue
        if (cls.includes('greeting')) continue
        if (cls.includes('copyright')) continue
        if (cls.includes('skeleton')) continue

        // Avoid deeply nested duplicates
        let isDuplicate = false
        for (const existing of candidates) {
          if (existing.el.contains(child) || child.contains(existing.el)) {
            if (child.textContent!.length <= existing.el.textContent!.length) {
              isDuplicate = true
              break
            }
          }
        }
        if (!isDuplicate) {
          candidates.push({ el: child, text })
        }
      }

      if (candidates.length >= 2) {
        for (const c of candidates) {
          const role = detectMessageRole(c.el)
          messages.push({ role, content: c.text.slice(0, 30000) })
        }
        console.log(`[yuanbao-capture] extracted ${messages.length} messages from direct children`)
      } else {
        console.log(`[yuanbao-capture] only ${candidates.length} candidates found (need >= 2)`)
      }
    }

    // ═══ Last resort: dump the raw HTML for debugging ═══
    if (messages.length === 0) {
      console.log('[yuanbao-capture] No messages found. Dumping content area HTML:')
      console.log(contentArea.innerHTML.substring(0, 2000))
    }
  }

  // ═══ Strategy 2: Broader search in any dialogue container ═══
  if (messages.length === 0) {
    const dialogueArea = document.querySelector('.agent-dialogue__content--common')
    if (dialogueArea) {
      const allChildren = dialogueArea.querySelectorAll('div, section, article, li')
      const candidates: { el: HTMLElement; text: string; alignRight: boolean }[] = []

      for (const child of allChildren) {
        const htmlChild = child as HTMLElement
        const rect = htmlChild.getBoundingClientRect()
        const text = (htmlChild.textContent || '').trim()
        const style = window.getComputedStyle(htmlChild)

        if (
          rect.width > 150 && rect.width < 950 &&
          rect.height > 20 && text.length > 15 &&
          rect.left > 100
        ) {
          const alignRight =
            style.marginLeft === 'auto' ||
            style.justifyContent === 'flex-end' ||
            style.textAlign === 'right'

          candidates.push({ el: htmlChild, text, alignRight })
        }
      }

      if (candidates.length >= 2) {
        for (const c of candidates) {
          messages.push({
            role: c.alignRight ? 'user' : 'assistant',
            content: c.text.slice(0, 30000)
          })
        }
      }
    }
  }

  return messages
}

/**
 * Detect message role from element structure.
 */
function detectMessageRole(el: HTMLElement): string {
  const className = (el.className || '').toString().toLowerCase()

  // Explicit class markers
  if (className.includes('user') || className.includes('human') ||
      className.includes('question') || className.includes('send') ||
      className.includes('right')) return 'user'
  if (className.includes('assistant') || className.includes('ai') ||
      className.includes('bot') || className.includes('answer') ||
      className.includes('receive') || className.includes('reply') ||
      className.includes('left')) return 'assistant'

  // Data attributes
  const roleAttr = el.getAttribute('data-role') || el.getAttribute('data-speaker') ||
    el.getAttribute('data-sender')
  if (roleAttr?.toLowerCase() === 'user') return 'user'
  if (roleAttr?.toLowerCase() === 'assistant') return 'assistant'

  // CSS alignment
  const style = window.getComputedStyle(el)
  if (style.marginLeft === 'auto' || style.justifyContent === 'flex-end') return 'user'
  if (style.marginRight === 'auto' || style.alignSelf === 'flex-start') return 'assistant'

  return 'user'
}

/**
 * Extract conversation ID from current URL.
 * Yuanbao URL: https://yuanbao.tencent.com/chat/{id}
 */
function extractConversationId(): string {
  const url = window.location.href
  const match = url.match(/\/chat\/([a-zA-Z0-9_-]+)/)
  if (match) return match[1]
  return ''
}

/**
 * Get base conversation ID (strip _N suffix used by Yuanbao for individual messages)
 */
function getBaseConversationId(): string {
  const raw = extractConversationId()
  return raw.replace(/_\d+$/, '')
}

/**
 * Extract conversation title from the page.
 */
function extractTitle(): string {
  // Strategy 1: Header name element
  const headerName = document.querySelector('.agent-dialogue__content--common__header__name')
  if (headerName?.textContent?.trim()) return headerName.textContent.trim()

  // Strategy 2: Document title (typically "conversation_title - Yuanbao" or similar)
  const docTitle = document.title || ''
  const separators = ['-', '–', '—', '|', '·']
  for (const sep of separators) {
    const idx = docTitle.lastIndexOf(` ${sep} `)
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
  id: string; title: string; url: string; messages: { role: string; content: string }[]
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
  const result = scrapeCurrentConversation()
  ipcRenderer.send('capture:scrape-result', result)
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
      url.includes('/session')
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

// ─── Sidebar Conversation List ──────────────────────

/**
 * Scrape the sidebar conversation list.
 * Yuanbao uses React click handlers — no <a> links.
 * We extract from .yb-tencent-yuanbao-list children.
 */
function scrapeSidebarConversations(): { id: string; title: string }[] {
  const seen = new Set<string>()
  const items: { id: string; title: string }[] = []

  function addItem(id: string, title: string): void {
    if (!id || id === 'new' || id === 'search' || id.length < 2) return
    if (id === 'favorites' || id === 'project' || id === 'agent') return
    const trimmed = title.trim()
    if (!trimmed || trimmed.length > 200) return
    // Filter out URLs as titles (non-conversation items)
    if (/^https?:\/\//.test(trimmed)) return
    // Filter out group headers and non-conversation labels
    const nonConvTexts = ['今天', '昨天', '本周', '本月', '7天内', '30天内',
      'Today', 'Yesterday', 'This Week', 'This Month',
      '置顶', 'Pinned', '收藏', 'Favorites',
      '更多', 'More', '加载更多', 'Load More',
      '搜索', 'Search', '新建对话', 'New Chat']
    if (nonConvTexts.some(t => trimmed === t)) return
    // Yuanbao message IDs like "abc_1", "abc_2" → strip suffix to get conversation ID
    const baseId = id.replace(/_\d+$/, '')
    if (seen.has(baseId)) return
    seen.add(baseId)
    items.push({ id: baseId, title: trimmed })
  }

  // ═══ Primary: Extract from .yb-tencent-yuanbao-list ═══
  const convList = document.querySelector('.yb-tencent-yuanbao-list')
  if (convList) {
    console.log('[yuanbao-capture] .yb-tencent-yuanbao-list found with', convList.children.length, 'children')
    for (let i = 0; i < convList.children.length; i++) {
      const el = convList.children[i] as HTMLElement
      const text = (el.textContent || '').trim()
      const cls = (el.className || '').toString().substring(0, 80)

      // Try to find conversation ID from React Fiber
      let convId = ''
      let fiberDepth = 0
      const fiberKey = Object.keys(el).find(k => k.startsWith('__reactFiber'))
      if (fiberKey) {
        try {
          let fiber = (el as any)[fiberKey]
          for (let d = 0; d < 25 && fiber; d++) {
            if (fiber.memoizedProps) {
              const props = fiber.memoizedProps
              // Check conversation object
              const conv = props.conversation || props.item || props.data || props
              if (conv?.conversation_id) { convId = String(conv.conversation_id); fiberDepth = d; break }
              if (conv?.id && typeof conv.id === 'string' && conv.id.length > 5) { convId = conv.id; fiberDepth = d; break }
              if (conv?.cid) { convId = String(conv.cid); fiberDepth = d; break }
              if (conv?.convId) { convId = String(conv.convId); fiberDepth = d; break }
              // Check for /chat/ in any prop
              for (const k of Object.keys(props)) {
                const v = props[k]
                if (typeof v === 'string' && v.includes('/chat/')) {
                  const m = v.match(/\/chat\/([a-zA-Z0-9_-]+)/)
                  if (m) { convId = m[1]; fiberDepth = d; break }
                }
              }
              if (convId) break
            }
            fiber = fiber.return
          }
        } catch { /* ignore */ }
      }

      // Try data attributes as fallback
      if (!convId) {
        convId = el.getAttribute('data-id') || el.getAttribute('data-conv-id') ||
                 el.getAttribute('data-conversation-id') || el.getAttribute('data-cid') || ''
      }

      // Try href on any child element
      if (!convId) {
        const linkEl = el.querySelector('[href*="/chat/"]')
        if (linkEl) {
          const href = linkEl.getAttribute('href') || ''
          const m = href.match(/\/chat\/([a-zA-Z0-9_-]+)/)
          if (m) convId = m[1]
        }
      }

      if (convId && text) {
        console.log(`[yuanbao-capture] sidebar[${i}]: id="${convId}" title="${text.substring(0,60)}" cls="${cls}" fiberDepth=${fiberDepth}`)
        addItem(convId, text.length > 50 ? text.substring(0, 50) : text)
      } else if (text && text.length > 1) {
        // Log skipped items for debugging
        console.log(`[yuanbao-capture] sidebar[${i}]: SKIPPED — no ID found. cls="${cls}" text="${text.substring(0,60)}"`)
      }
    }
  } else {
    console.log('[yuanbao-capture] .yb-tencent-yuanbao-list NOT FOUND — looking for alternatives...')
    // Log what IS in the sidebar
    const navContent = document.querySelector('.yb-nav__content')
    if (navContent) {
      console.log('[yuanbao-capture] .yb-nav__content children:', navContent.children.length)
      for (let i = 0; i < navContent.children.length; i++) {
        const c = navContent.children[i] as HTMLElement
        console.log(`[yuanbao-capture]   navChild[${i}]: tag=${c.tagName} cls="${(c.className||'').toString().substring(0,80)}"`)
      }
    }
  }

  // ═══ Fallback: Any element with /chat/ in href (may not exist, but keep as fallback) ═══
  if (items.length === 0) {
    document.querySelectorAll('a[href*="/chat/"], [href*="/chat/"]').forEach((el) => {
      const href = el.getAttribute('href') || ''
      const match = href.match(/\/chat\/([a-zA-Z0-9_-]+)/)
      if (match) {
        addItem(match[1], (el.textContent || '').trim() || '未命名')
      }
    })
  }

  // ═══ Fallback: Any element with data attributes for conversation ═══
  if (items.length === 0) {
    document.querySelectorAll('[data-conversation-id], [data-conv-id], [data-id]').forEach((el) => {
      const id = el.getAttribute('data-conversation-id') ||
                 el.getAttribute('data-conv-id') ||
                 el.getAttribute('data-id') || ''
      if (id) {
        addItem(id, (el.textContent || '').trim().substring(0, 50) || '未命名')
      }
    })
  }

  console.log('[yuanbao-capture] scrapeSidebarConversations found', items.length, 'items')
  return items
}

/**
 * Find scrollable containers in the sidebar.
 */
function findSidebarScrollContainers(): HTMLElement[] {
  const containers: HTMLElement[] = []
  const seen = new Set<HTMLElement>()

  // Primary: .yb-nav__content and its children
  const navContent = document.querySelector('.yb-nav__content')
  if (navContent) {
    const htmlNav = navContent as HTMLElement
    if (htmlNav.scrollHeight > htmlNav.clientHeight + 20) {
      seen.add(htmlNav)
      containers.push(htmlNav)
    }
    // Also check children
    for (const child of navContent.children) {
      const htmlChild = child as HTMLElement
      if (htmlChild.scrollHeight > htmlChild.clientHeight + 20) {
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
 * Scroll sidebar to load all lazy items.
 */
async function scrollAndScrapeSidebar(): Promise<{ id: string; title: string }[]> {
  console.log('[yuanbao-capture] Starting sidebar scrape...')

  await expandAllSidebarSections()
  await new Promise((r) => setTimeout(r, 1000))

  let currentItems = scrapeSidebarConversations()
  console.log('[yuanbao-capture] Initial:', currentItems.length, 'conversations')

  const scrollContainers = findSidebarScrollContainers()
  console.log('[yuanbao-capture] Found', scrollContainers.length, 'scrollable containers')

  if (scrollContainers.length === 0) return currentItems

  for (const container of scrollContainers) {
    let previousCount = currentItems.length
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
      currentItems = scrapeSidebarConversations()

      if (currentItems.length === previousCount) {
        noChangeRounds++
        if (noChangeRounds >= 5) break
      } else {
        noChangeRounds = 0
        previousCount = currentItems.length
      }
    }

    container.scrollTop = 0
  }

  console.log('[yuanbao-capture] Sidebar scrape done:', currentItems.length)
  return currentItems
}

ipcRenderer.on('capture:list-sidebar', async () => {
  try {
    const items = await scrollAndScrapeSidebar()
    ipcRenderer.send('capture:sidebar-result', items)
  } catch (err) {
    console.error('[yuanbao-capture] sidebar error:', err)
    ipcRenderer.send('capture:sidebar-result', [])
  }
})

console.log('[yuanbao-capture] Preload script loaded')
