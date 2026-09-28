import * as L from "../shared/logger";
import { collectAttachmentsFromDom, collectAttachmentsFromMessageContent, type AttachmentCandidate } from "../shared/message-attachments";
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
 * DeepSeek Chat BrowserView preload script.
 *
 * Platform: chat.deepseek.com
 * Strategy: API interception for messages (DOM scraping fails due to virtual list)
 */

// ── API Interception ────────────────────────────────

// Store intercepted message data per conversation (attachments: TODO-001)
const interceptedMessages = new Map<string, { role: string; content: string; attachments: AttachmentCandidate[] }[]>()

// Store the captured Bearer token for sync-delete
;(window as any).__deepseekCapturedToken = ''

// Override fetch to intercept history_messages API
const originalFetch = window.fetch
window.fetch = async function (...args: Parameters<typeof fetch>): Promise<Response> {
  const url = typeof args[0] === 'string' ? args[0] : (args[0] as Request).url
  const options = args[1] as RequestInit | undefined

  // Capture Authorization header from API calls
  if (url.includes('/api/') && !(window as any).__deepseekCapturedToken) {
    let auth: string | undefined
    if (options?.headers) {
      if (options.headers instanceof Headers) {
        auth = options.headers.get('Authorization') || undefined
      } else if (typeof options.headers === 'object') {
        const h = options.headers as Record<string, string>
        auth = h['Authorization'] || h['authorization']
      }
    }
    if (!auth && args[0] instanceof Request) {
      auth = args[0].headers.get('Authorization') || undefined
    }
    if (auth && auth.startsWith('Bearer ')) {
      ;(window as any).__deepseekCapturedToken = auth.substring(7)
      L.clog("deepseek-capture", '[deepseek-capture] Captured Bearer token from fetch, length:', auth.length)
    }
  }

  const response = await originalFetch.apply(this, args)
  L.clog("deepseek-capture", `[deepseek-capture] fetch: ${url}`)

  try {
    if (url.includes('/api/v0/chat/history_messages')) {
      const cloned = response.clone()
      const data = await cloned.json()
      L.clog("deepseek-capture", `[deepseek-capture] history_messages response: code=${data?.code}, hasData=${!!data?.data}`)
      if (data?.data?.messages && Array.isArray(data.data.messages)) {
        // Extract conversation ID from URL
        const urlObj = new URL(url, window.location.origin)
        const sessionId = urlObj.searchParams.get('chat_session_id') || ''
        const messages = data.data.messages.map((m: any) => ({
          role: m.role === 'user' || m.role === 'human' ? 'user' : 'assistant',
          content: m.content || '',
          attachments: collectAttachmentsFromMessageContent(m, m.content || '')
        }))
        interceptedMessages.set(sessionId, messages)
        L.clog("deepseek-capture", `[deepseek-capture] Intercepted ${messages.length} messages for session ${sessionId}`)
      }
    }
  } catch (e) {
    L.clog("deepseek-capture", `[deepseek-capture] fetch intercept error: ${e}`)
  }

  return response
}

// Also intercept XMLHttpRequest (DeepSeek might use XHR instead of fetch)
;(function() {
  const origXHROpen = XMLHttpRequest.prototype.open
  const origXHRSend = XMLHttpRequest.prototype.send

  ;(XMLHttpRequest.prototype as any).open = function(this: any, method: string, url: string | URL) {
    this.__ds_url = String(url)
    this.__ds_method = method
    return origXHROpen.apply(this, arguments as any)
  }

  ;(XMLHttpRequest.prototype as any).send = function(this: any) {
    const url = this.__ds_url || ''
    
    if (url.includes('/api/v0/chat/history_messages')) {
      L.clog("deepseek-capture", `[deepseek-capture] XHR: ${url}`)
      this.addEventListener('load', () => {
        try {
          const data = JSON.parse(this.responseText)
          L.clog("deepseek-capture", `[deepseek-capture] XHR history_messages response: code=${data?.code}, hasData=${!!data?.data}`)
          if (data?.data?.messages && Array.isArray(data.data.messages)) {
            const urlObj = new URL(url, window.location.origin)
            const sessionId = urlObj.searchParams.get('chat_session_id') || ''
            const messages = data.data.messages.map((m: any) => ({
              role: m.role === 'user' || m.role === 'human' ? 'user' : 'assistant',
              content: m.content || '',
              attachments: collectAttachmentsFromMessageContent(m, m.content || '')
            }))
            interceptedMessages.set(sessionId, messages)
            L.clog("deepseek-capture", `[deepseek-capture] XHR Intercepted ${messages.length} messages for session ${sessionId}`)
          }
        } catch (e) {
          L.clog("deepseek-capture", `[deepseek-capture] XHR intercept error: ${e}`)
        }
      })
    }
    
    return origXHRSend.apply(this, arguments as any)
  }
})()

// IPC handler to retrieve intercepted messages
ipcRenderer.on('capture:get-intercepted-messages', (_e, sessionId: string) => {
  const messages = interceptedMessages.get(sessionId) || []
  L.clog("deepseek-capture", `[deepseek-capture] get-intercepted-messages for ${sessionId}: ${messages.length} msgs`)
  ipcRenderer.send('capture:intercepted-messages-result', { sessionId, messages })
})

// ── DOM Scraping ────────────────────────────────────

function scrapeSidebarConversations(): { id: string; title: string }[] {
  const items: { id: string; title: string }[] = []
  const seen = new Set<string>()

  // Strategy 1: Look for links with /a/chat/s/ pattern
  const links = document.querySelectorAll('a[href*="/a/chat/s/"]')
  L.clog("deepseek-capture", '[deepseek-capture] Found', links.length, 'links with /a/chat/s/')
  for (const link of links) {
    const href = link.getAttribute('href') || ''
    const m = href.match(/\/a\/chat\/s\/([a-f0-9-]+)/i)
    if (m) {
      const id = m[1]
      const title = link.textContent?.trim() || ''
      if (id && title && title.length < 200 && !seen.has(id)) {
        seen.add(id)
        items.push({ id, title })
        L.clog("deepseek-capture", '[deepseek-capture]   Found:', title, '->', id)
      }
    }
  }

  // Strategy 2: Look for elements with data attributes
  if (items.length === 0) {
    const convItems = document.querySelectorAll('[data-item-id], [data-conversation-id], [data-session-id], [data-id]')
    L.clog("deepseek-capture", '[deepseek-capture] Found', convItems.length, 'elements with data attributes')
    for (const el of convItems) {
      const id = el.getAttribute('data-item-id') ||
                 el.getAttribute('data-conversation-id') ||
                 el.getAttribute('data-session-id') ||
                 el.getAttribute('data-id') || ''
      const title = el.textContent?.trim() || ''
      if (id && title && title.length < 200 && !seen.has(id)) {
        seen.add(id)
        items.push({ id, title })
      }
    }
  }

  // Strategy 3: Look for elements with specific classes
  if (items.length === 0) {
    const candidates = document.querySelectorAll(
      '.conversation-item, .chat-item, .session-item, .message-item, ' +
      '[class*="conversation"], [class*="chat-item"], [class*="session"], [class*="message"]'
    )
    L.clog("deepseek-capture", '[deepseek-capture] Found', candidates.length, 'elements with class patterns')
    for (const el of candidates) {
      const text = el.textContent?.trim() || ''
      // Skip if it looks like a date header or button
      if (/^\d{4}-\d{2}$/.test(text) || text === 'New chat' || text.length < 2) continue
      if (/^\d+\s+(Days?|Hours?|Months?|Years?)$/i.test(text)) continue
      // Try to extract ID from element or parent
      const id = el.id || el.getAttribute('data-id') || ''
      if (id && text && text.length < 200 && !seen.has(id)) {
        seen.add(id)
        items.push({ id, title: text })
      }
    }
  }

  L.clog("deepseek-capture", '[deepseek-capture] Sidebar scrape found:', items.length, 'conversations')
  return items
}

function scrapeCurrentConversation(): { id: string; title: string; url: string; messages: { role: string; content: string; attachments: AttachmentCandidate[] }[] } | null {
  const url = window.location.href
  // DeepSeek URL pattern: /a/chat/s/{uuid}
  const m = url.match(/\/a\/chat\/s\/([a-f0-9-]+)/i)
  const id = m ? m[1] : ''
  if (!id) return null

  const title = document.title || 'Untitled'
  const messages: { role: string; content: string; attachments: AttachmentCandidate[] }[] = []

  // Try to find message containers
  const messageEls = document.querySelectorAll(
    '.message, .chat-message, [class*="message"], [class*="bubble"]'
  )
  for (const el of messageEls) {
    const text = el.textContent?.trim() || ''
    const attachments = collectAttachmentsFromDom(el, text)
    if (text.length < 2 && attachments.length === 0) continue
    // Try to determine role from class
    const role = el.classList.toString().includes('user') || el.classList.toString().includes('human')
      ? 'user'
      : 'assistant'
    messages.push({ role, content: text.slice(0, 30000), attachments })
  }

  return { id, title, url, messages }
}

// ── IPC Handlers ────────────────────────────────────

ipcRenderer.on('capture:do-scrape', () => {
  L.clog("deepseek-capture", '[deepseek-capture] capture:do-scrape received')
  const result = scrapeCurrentConversation()
  L.clog("deepseek-capture", '[deepseek-capture] scrape result:', result ? `${result.messages.length} msgs` : 'null')
  ipcRenderer.send('capture:scrape-result', result)
})

ipcRenderer.on('capture:list-sidebar', async () => {
  L.clog("deepseek-capture", '[deepseek-capture] capture:list-sidebar received')
  const items = scrapeSidebarConversations()
  ipcRenderer.send('capture:sidebar-result', items)
})

ipcRenderer.on('capture:set-auto', (_e, _enabled: boolean) => {
  L.clog("deepseek-capture", '[deepseek-capture] capture:set-auto received')
})

// Proactively capture token from localStorage
;(async () => {
  try {
    await new Promise(r => setTimeout(r, 1000))
    if (!(window as any).__deepseekCapturedToken) {
      // DeepSeek stores token in localStorage as JSON: {"value": "...", "__version": "0"}
      const raw = localStorage.getItem('userToken')
      if (raw) {
        try {
          const parsed = JSON.parse(raw)
          if (parsed && parsed.value) {
            ;(window as any).__deepseekCapturedToken = parsed.value
            L.clog("deepseek-capture", '[deepseek-capture] Captured token from localStorage: userToken.value, length:', parsed.value.length)
          }
        } catch (e) {
          // If not JSON, use raw value
          if (raw.length > 20) {
            ;(window as any).__deepseekCapturedToken = raw.startsWith('Bearer ') ? raw.substring(7) : raw
            L.clog("deepseek-capture", '[deepseek-capture] Captured raw token from userToken, length:', raw.length)
          }
        }
      }
      // Fallback: check other keys
      if (!(window as any).__deepseekCapturedToken) {
        const tokenKeys = ['ds_session_token', 'token', 'access_token', 'auth_token', 'deepseek_session', 'settingsJwt']
        for (const key of tokenKeys) {
          const val = localStorage.getItem(key)
          if (val && val.length > 20) {
            ;(window as any).__deepseekCapturedToken = val.startsWith('Bearer ') ? val.substring(7) : val
            L.clog("deepseek-capture", '[deepseek-capture] Captured token from localStorage:', key, 'length:', val.length)
            break
          }
        }
      }
    }
    L.clog("deepseek-capture", '[deepseek-capture] Token status:', (window as any).__deepseekCapturedToken ? 'captured' : 'not captured')
  } catch (e) {
    L.clog("deepseek-capture", '[deepseek-capture] Token capture error:', e)
  }
})()

L.clog("deepseek-capture", '[deepseek-capture] Preload script loaded')
