import * as L from "../shared/logger";
import { scrapeCurrentConversation, scrollAndScrapeSidebar } from "../shared/yuanbao-import";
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
 * Page-side extraction lives in src/shared/yuanbao-import.ts (TODO-003) so
 * the CLI headless import reuses the exact same logic; this file is IPC glue
 * only.
 *
 * Platform structure (analyzed from yuanbao.tencent.com):
 * - Next.js SPA with TDesign components
 * - Sidebar: .yb-recent-conv-list > .yb-recent-conv-list__item > .yb-recent-conv-list__item-name[data-item-id]
 * - Chat: .agent-chat__list > items with .agent-chat__bubble--human / .agent-chat__bubble--ai
 * - Message content: .agent-chat__bubble__content
 * - Title: .agent-dialogue__content--common__header__name
 * - URL: /chat/{agentId}/{conversationId}
 */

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
