import * as L from "../shared/logger";
import { abortGroupScrape, DEFAULT_GROUP_SCRAPE_BUDGET_MS, inspectDoubaoGroupDomReadiness, scrapeCurrentConversation, scrapeProjectGroupsDetailed, scrollAndScrapeSidebar } from "../shared/doubao-import";
import { ipcRenderer } from 'electron'

// Bridge preload logs to the main-process L0 file sink (contract §6.6).
L.setForwarder((rec) => {
  try {
    ipcRenderer.send('log:forward', rec)
  } catch {
    /* never break capture flow */
  }
})

// This preload script is injected into the BrowserView that loads doubao.com.
// Page-side extraction lives in src/shared/doubao-import.ts (TODO-003) so the
// CLI headless import reuses the exact same logic; this file is IPC glue only.
// Strategy: DOM scraping (more reliable than fetch interception for obfuscated SPAs).

// ─── IPC Communication ──────────────────────────────

// Respond to manual capture requests from main process
ipcRenderer.on('capture:do-scrape', () => {
  const result = scrapeCurrentConversation()
  ipcRenderer.send('capture:scrape-result', result)
})

// ─── Auto Capture via URL Change Detection ──────────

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

    // Only send if URL changed or message count increased
    if (currentUrl !== lastUrl || result.messages.length > lastMessageCount) {
      lastUrl = currentUrl
      lastMessageCount = result.messages.length
      ipcRenderer.send('capture:auto-captured', { ...result, vendor: 'doubao' })
    }
  }, 5000) // Check every 5 seconds
}

function stopAutoCapture(): void {
  if (autoCaptureTimer) {
    clearInterval(autoCaptureTimer)
    autoCaptureTimer = null
  }
}

ipcRenderer.on('capture:set-auto', (_e, enabled: boolean) => {
  if (enabled) {
    startAutoCapture()
  } else {
    stopAutoCapture()
  }
})

// ─── Fetch Interception — captures doubao API responses ──────

const originalFetch = window.fetch
window.fetch = async function (...args: Parameters<typeof fetch>): Promise<Response> {
  const response = await originalFetch.apply(this, args)
  const url = typeof args[0] === 'string' ? args[0] : (args[0] as Request).url

  try {
    if (
      url.includes('/chat') ||
      url.includes('/conversation') ||
      url.includes('/message') ||
      url.includes('/samantha') ||
      url.includes('/alice')
    ) {
      const cloned = response.clone()
      const contentType = cloned.headers.get('content-type') || ''

      if (contentType.includes('json')) {
        const data = await cloned.json()

        // Send full data for conversation-list-like responses
        // These typically contain arrays of conversation objects with IDs and titles
        const isListResponse = Array.isArray(data?.data) ||
          Array.isArray(data?.conversations) ||
          Array.isArray(data?.items) ||
          Array.isArray(data?.list) ||
          (data?.data && typeof data.data === 'object' && Object.values(data.data).some(v => Array.isArray(v)))

        ipcRenderer.send('capture:api-intercepted', {
          url,
          method: typeof args[0] === 'string' ? (args[1]?.method || 'GET') : (args[0] as Request).method,
          dataKeys: Object.keys(data || {}),
          isList: isListResponse,
          fullData: isListResponse ? data : undefined,
          timestamp: Date.now()
        })
      } else if (contentType.includes('event-stream') || contentType.includes('text')) {
        ipcRenderer.send('capture:api-intercepted', {
          url,
          type: 'stream',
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
    const items = await scrollAndScrapeSidebar()
    ipcRenderer.send('capture:sidebar-result', items)
  } catch (err) {
    L.clogError("doubao-capture", '[douxia] sidebar scrape error:', err)
    ipcRenderer.send('capture:sidebar-result', [])
  }
})

// TODO-040: main process polls this while a hidden view is temporarily
// attached, so the attach/retry waits for a real sidebar render instead of a
// fixed sleep. The probe is shared with the scraper to avoid a second contract.
ipcRenderer.on('capture:group-dom-readiness', () => {
  try {
    ipcRenderer.send('capture:group-dom-readiness-result', inspectDoubaoGroupDomReadiness())
  } catch (err) {
    L.clogError("doubao-capture", '[douxia] group readiness probe failed:', err)
    ipcRenderer.send('capture:group-dom-readiness-result', {
      projectLabels: 0,
      chatLinks: 0,
      folderRows: 0,
      ready: false,
    })
  }
})

// Stop button (capture:cancel-import → capture:groups-abort): the group
// scrape runs long (expand clicks + sleeps) and must wind down promptly
// instead of clicking around in the user's sidebar after the import stopped.
ipcRenderer.on('capture:groups-abort', () => {
  abortGroupScrape()
})

// Main process requests platform group membership during import (TODO-002).
ipcRenderer.on('capture:list-groups', async () => {
  // Request arrived: log the start and the budget so a missing result can be
  // told apart from a request that never reached the page (TODO-029).
  L.clog("doubao-capture", `[douxia] group scrape: start (budget ${DEFAULT_GROUP_SCRAPE_BUDGET_MS}ms)`)
  try {
    const result = await scrapeProjectGroupsDetailed()
    ipcRenderer.send('capture:groups-result', result)
  } catch (err) {
    L.clogError("doubao-capture", '[douxia] group scrape failed:', err)
    ipcRenderer.send('capture:groups-result', { groups: [], status: 'unavailable', reason: 'NO_CHAT_LINKS' })
  }
})
