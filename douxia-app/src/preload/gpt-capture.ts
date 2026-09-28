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
 * ChatGPT BrowserView preload script.
 *
 * Platform: chatgpt.com
 * Strategy: API interception for messages (DOM scraping fails due to virtual list)
 */

// ── API Interception ────────────────────────────────

// Store intercepted message data per conversation (attachments: TODO-001)
const interceptedMessages = new Map<string, { role: string; content: string; attachments: AttachmentCandidate[] }[]>()

// Store the captured Authorization Bearer token for sync-delete
;(window as any).__gptCapturedToken = ''

// Override fetch to intercept conversation API
const originalFetch = window.fetch
window.fetch = async function (...args: Parameters<typeof fetch>): Promise<Response> {
  const url = typeof args[0] === 'string' ? args[0] : (args[0] as Request).url
  const options = args[1] as RequestInit | undefined
  
  // Capture Authorization header from backend-api calls
  if (url.includes('/backend-api/') && !(window as any).__gptCapturedToken) {
    let auth: string | undefined
    // Check options.headers (fetch(url, { headers: {...} }))
    if (options?.headers) {
      if (options.headers instanceof Headers) {
        auth = options.headers.get('Authorization') || undefined
      } else if (typeof options.headers === 'object') {
        const h = options.headers as Record<string, string>
        auth = h['Authorization'] || h['authorization']
      }
    }
    // Check Request object headers (fetch(new Request(...)))
    if (!auth && args[0] instanceof Request) {
      auth = args[0].headers.get('Authorization') || undefined
    }
    if (auth && auth.startsWith('Bearer ')) {
      ;(window as any).__gptCapturedToken = auth.substring(7)
      L.clog("gpt-capture", '[gpt-capture] Captured Bearer token from fetch, length:', auth.length)
    }
  }

  const response = await originalFetch.apply(this, args)
  L.clog("gpt-capture", `[gpt-capture] fetch: ${url}`)

  try {
    // Capture accessToken from /api/auth/session response
    if (url.includes('/backend-api/api/auth/session') || url.includes('/api/auth/session')) {
      const cloned = response.clone()
      const data = await cloned.json()
      if (data?.accessToken && !(window as any).__gptCapturedToken) {
        ;(window as any).__gptCapturedToken = data.accessToken
        L.clog("gpt-capture", '[gpt-capture] Captured accessToken from session endpoint, length:', data.accessToken.length)
      }
    }

    // Intercept conversation API calls
    if (url.includes('/backend-api/conversation/')) {
      const cloned = response.clone()
      const data = await cloned.json()
      L.clog("gpt-capture", `[gpt-capture] conversation response keys:`, Object.keys(data || {}))
      
      // Extract conversation ID from URL
      const urlMatch = url.match(/\/backend-api\/conversation\/([a-f0-9-]+)/i)
      const conversationId = urlMatch ? urlMatch[1] : ''
      
      if (data?.mapping && conversationId) {
        const mapping = data.mapping
        const messages: { role: string; content: string; attachments: AttachmentCandidate[] }[] = []
        
        for (const node of Object.values(mapping)) {
          const anyNode = node as any
          if (anyNode.message && anyNode.message.content) {
            const role = anyNode.message.author?.role
            if (role === 'user' || role === 'assistant') {
              const content = anyNode.message.content
              let text = ''
              if (Array.isArray(content)) {
                text = content.map((c: any) => c.text || '').join('\n')
              } else if (typeof content === 'string') {
                text = content
              }
              
              const attachments = collectAttachmentsFromMessageContent(content, text)
              if (text.length > 0 || attachments.length > 0) {
                messages.push({ role, content: text, attachments })
              }
            }
          }
        }
        
        // Sort by creation time
        messages.sort((a, b) => {
          const nodeA = Object.values(mapping).find((n: any) => n.message?.content && 
            (Array.isArray(n.message.content) ? n.message.content.map((c: any) => c.text || '').join('\n') : n.message.content) === a.content)
          const nodeB = Object.values(mapping).find((n: any) => n.message?.content && 
            (Array.isArray(n.message.content) ? n.message.content.map((c: any) => c.text || '').join('\n') : n.message.content) === b.content)
          return ((nodeA as any)?.message?.create_time || 0) - ((nodeB as any)?.message?.create_time || 0)
        })
        
        interceptedMessages.set(conversationId, messages)
        L.clog("gpt-capture", `[gpt-capture] Intercepted ${messages.length} messages for conversation ${conversationId}`)
      }
    }
  } catch (e) {
    L.clog("gpt-capture", `[gpt-capture] fetch intercept error: ${e}`)
  }

  return response
}

// Also intercept XMLHttpRequest (ChatGPT might use XHR instead of fetch)
;(function() {
  const origXHROpen = XMLHttpRequest.prototype.open
  const origXHRSend = XMLHttpRequest.prototype.send
  const origXHRSetRequestHeader = XMLHttpRequest.prototype.setRequestHeader

  ;(XMLHttpRequest.prototype as any).open = function(this: any, method: string, url: string | URL) {
    this.__gpt_url = String(url)
    this.__gpt_method = method
    this.__gpt_headers = {}
    return origXHROpen.apply(this, arguments as any)
  }

  ;(XMLHttpRequest.prototype as any).setRequestHeader = function(this: any, name: string, value: string) {
    if (this.__gpt_headers) {
      this.__gpt_headers[name.toLowerCase()] = value
    }
    return origXHRSetRequestHeader.apply(this, arguments as any)
  }

  ;(XMLHttpRequest.prototype as any).send = function(this: any) {
    const url = this.__gpt_url || ''
    
    // Capture Authorization header from backend-api calls
    if (url.includes('/backend-api/') && this.__gpt_headers) {
      const auth = this.__gpt_headers['authorization']
      if (auth && auth.startsWith('Bearer ') && !(window as any).__gptCapturedToken) {
        ;(window as any).__gptCapturedToken = auth.substring(7)
        L.clog("gpt-capture", '[gpt-capture] Captured Bearer token from XHR')
      }
    }
    
    if (url.includes('/backend-api/conversation/')) {
      L.clog("gpt-capture", `[gpt-capture] XHR: ${url}`)
      this.addEventListener('load', () => {
        try {
          const data = JSON.parse(this.responseText)
          L.clog("gpt-capture", `[gpt-capture] XHR conversation response keys:`, Object.keys(data || {}))
          
          const urlMatch = url.match(/\/backend-api\/conversation\/([a-f0-9-]+)/i)
          const conversationId = urlMatch ? urlMatch[1] : ''
          
          if (data?.mapping && conversationId) {
            const mapping = data.mapping
            const messages: { role: string; content: string; attachments: AttachmentCandidate[] }[] = []
            
            for (const node of Object.values(mapping)) {
              const anyNode = node as any
              if (anyNode.message && anyNode.message.content) {
                const role = anyNode.message.author?.role
                if (role === 'user' || role === 'assistant') {
                  const content = anyNode.message.content
                  let text = ''
                  if (Array.isArray(content)) {
                    text = content.map((c: any) => c.text || '').join('\n')
                  } else if (typeof content === 'string') {
                    text = content
                  }
                  
                  const attachments = collectAttachmentsFromMessageContent(content, text)
                  if (text.length > 0 || attachments.length > 0) {
                    messages.push({ role, content: text, attachments })
                  }
                }
              }
            }
            
            messages.sort((a, b) => {
              const nodeA = Object.values(mapping).find((n: any) => n.message?.content && 
                (Array.isArray(n.message.content) ? n.message.content.map((c: any) => c.text || '').join('\n') : n.message.content) === a.content)
              const nodeB = Object.values(mapping).find((n: any) => n.message?.content && 
                (Array.isArray(n.message.content) ? n.message.content.map((c: any) => c.text || '').join('\n') : n.message.content) === b.content)
              return ((nodeA as any)?.message?.create_time || 0) - ((nodeB as any)?.message?.create_time || 0)
            })
            
            interceptedMessages.set(conversationId, messages)
            L.clog("gpt-capture", `[gpt-capture] XHR Intercepted ${messages.length} messages for conversation ${conversationId}`)
          }
        } catch (e) {
          L.clog("gpt-capture", `[gpt-capture] XHR intercept error: ${e}`)
        }
      })
    }
    
    return origXHRSend.apply(this, arguments as any)
  }
})()

// ── DOM Scraping ───────────────────────────────────

function scrapeSidebarConversations(): { id: string; title: string }[] {
  const items: { id: string; title: string }[] = []
  const seen = new Set<string>()

  // Look for links with /c/ pattern
  const links = document.querySelectorAll('a[href*="/c/"]')
  L.clog("gpt-capture", '[gpt-capture] Found', links.length, 'links with /c/')
  for (const link of links) {
    const href = link.getAttribute('href') || ''
    const m = href.match(/\/c\/([a-f0-9-]+)/i)
    if (m) {
      const id = m[1]
      const title = link.textContent?.trim() || ''
      if (id && title && title.length < 200 && !seen.has(id)) {
        seen.add(id)
        items.push({ id, title })
        L.clog("gpt-capture", '[gpt-capture]   Found:', title, '->', id)
      }
    }
  }

  L.clog("gpt-capture", '[gpt-capture] Sidebar scrape found:', items.length, 'conversations')
  return items
}

function scrapeCurrentConversation(): { id: string; title: string; url: string; messages: { role: string; content: string; attachments: AttachmentCandidate[] }[] } | null {
  const url = window.location.href
  const m = url.match(/\/c\/([a-f0-9-]+)/i)
  const id = m ? m[1] : ''
  if (!id) return null

  const title = document.title || 'Untitled'
  const messages: { role: string; content: string; attachments: AttachmentCandidate[] }[] = []

  // Use the correct selector for ChatGPT messages
  const messageEls = document.querySelectorAll('[data-message-author-role]')
  L.clog("gpt-capture", '[gpt-capture] Found', messageEls.length, 'messages with [data-message-author-role]')
  
  for (const el of messageEls) {
    const role = el.getAttribute('data-message-author-role') || 'assistant'
    const msgId = el.getAttribute('data-message-id') || ''
    
    // Get text content, excluding "ChatGPT said:" prefix
    let text = el.textContent?.trim() || ''
    if (text.startsWith('ChatGPT said:')) {
      text = text.slice('ChatGPT said:'.length).trim()
    }
    
    const attachments = collectAttachmentsFromDom(el, text)
    if (text.length < 2 && attachments.length === 0) continue
    
    // Filter out system/greeting messages (first assistant message with generic greeting)
    const isGreeting = role === 'assistant' && (
      text.startsWith('Hello!') ||
      text.startsWith('Hi!') ||
      text.startsWith('Hey!') ||
      text.startsWith('How can I help') ||
      text.startsWith('What can I help') ||
      text.startsWith('I\'m running on') ||
      text.startsWith('If you\'re using ChatGPT')
    )
    if (isGreeting) {
      L.clog("gpt-capture", '[gpt-capture]   Skipping greeting:', text.slice(0, 50))
      continue
    }
    
    // Normalize role
    const normalizedRole = role === 'user' ? 'user' : 'assistant'
    messages.push({ role: normalizedRole, content: text.slice(0, 30000), attachments })
    L.clog("gpt-capture", '[gpt-capture]   Message:', normalizedRole, msgId, text.slice(0, 50))
  }

  L.clog("gpt-capture", '[gpt-capture] Scraped', messages.length, 'messages from conversation', id)
  return { id, title, url, messages }
}

// ── IPC Handlers ────────────────────────────────────

ipcRenderer.on('capture:do-scrape', () => {
  L.clog("gpt-capture", '[gpt-capture] capture:do-scrape received')
  const result = scrapeCurrentConversation()
  L.clog("gpt-capture", '[gpt-capture] scrape result:', result ? `${result.messages.length} msgs` : 'null')
  ipcRenderer.send('capture:scrape-result', result)
})

ipcRenderer.on('capture:list-sidebar', async () => {
  L.clog("gpt-capture", '[gpt-capture] capture:list-sidebar received')
  const items = scrapeSidebarConversations()
  ipcRenderer.send('capture:sidebar-result', items)
})

ipcRenderer.on('capture:set-auto', (_e, _enabled: boolean) => {
  L.clog("gpt-capture", '[gpt-capture] capture:set-auto received')
})

// Handle request for intercepted/scraped messages
ipcRenderer.on('capture:get-intercepted-messages', async (_e, sessionId: string) => {
  L.clog("gpt-capture", '[gpt-capture] capture:get-intercepted-messages received for session:', sessionId)
  
  // Check if we have intercepted messages from preload's fetch/XHR override
  const preloadMessages = interceptedMessages.get(sessionId)
  
  if (preloadMessages && preloadMessages.length > 0) {
    L.clog("gpt-capture", '[gpt-capture] Using intercepted messages from preload:', preloadMessages.length)
    
    // Filter out greetings
    const filteredMessages = preloadMessages.filter((m) => {
      if (m.role === 'assistant') {
        const isGreeting = m.content.startsWith('Hello!') ||
          m.content.startsWith('Hi!') ||
          m.content.startsWith('Hey!') ||
          m.content.startsWith('How can I help') ||
          m.content.startsWith('What can I help') ||
          m.content.startsWith('I\'m running on') ||
          m.content.startsWith('If you\'re using ChatGPT')
        if (isGreeting) {
          L.clog("gpt-capture", '[gpt-capture]   Skipping greeting:', m.content.slice(0, 50))
          return false
        }
      }
      return true
    })
    
    L.clog("gpt-capture", '[gpt-capture] Returning', filteredMessages.length, 'messages (after filtering)')
    ipcRenderer.send('capture:intercepted-messages-result', {
      sessionId,
      messages: filteredMessages,
      updated_at: new Date().toISOString()
    })
    return
  }
  
  L.clog("gpt-capture", '[gpt-capture] No intercepted messages, falling back to DOM scraping...')
  
  // Diagnostic: find scrollable containers
  const allElements = document.querySelectorAll('*')
  const scrollableElements: Element[] = []
  for (const el of allElements) {
    const style = window.getComputedStyle(el)
    if (style.overflow === 'auto' || style.overflow === 'scroll' || 
        style.overflowY === 'auto' || style.overflowY === 'scroll') {
      if (el.scrollHeight > el.clientHeight) {
        scrollableElements.push(el)
        L.clog("gpt-capture", '[gpt-capture] Scrollable:', el.tagName, el.className?.slice?.(0, 50), 'scrollHeight:', el.scrollHeight, 'clientHeight:', el.clientHeight)
      }
    }
  }
  
  // Find the correct scroll container
  const scrollContainer = scrollableElements[0] || 
                          document.querySelector('[class*="thread"]') || 
                          document.querySelector('main') || 
                          document.documentElement
  
  L.clog("gpt-capture", '[gpt-capture] Using scroll container:', scrollContainer.tagName, scrollContainer.className?.slice?.(0, 50))
  
  // First scroll to top to start from beginning
  scrollContainer.scrollTop = 0
  window.scrollTo(0, 0)
  await new Promise(r => setTimeout(r, 1000))
  
  // Then scroll down slowly to load all messages
  let prevCount = 0
  let stableCount = 0
  const maxAttempts = 20
  
  for (let i = 0; i < maxAttempts; i++) {
    // Scroll down
    scrollContainer.scrollTop += 500
    window.scrollBy(0, 500)
    await new Promise(r => setTimeout(r, 500))
    
    const currentCount = document.querySelectorAll('[data-message-author-role]').length
    L.clog("gpt-capture", '[gpt-capture] Scroll', i + 1, ':', currentCount, 'messages')
    
    if (currentCount === prevCount) {
      stableCount++
      if (stableCount >= 3) {
        L.clog("gpt-capture", '[gpt-capture] Message count stable at', currentCount)
        break
      }
    } else {
      stableCount = 0
    }
    prevCount = currentCount
  }
  
  const result = scrapeCurrentConversation()
  const domMessages = result ? result.messages : []
  L.clog("gpt-capture", '[gpt-capture] Returning', domMessages.length, 'messages for session:', sessionId)
  ipcRenderer.send('capture:intercepted-messages-result', {
    sessionId,
    messages: domMessages,
    updated_at: new Date().toISOString()
  })
})

// Proactively fetch the session to capture the accessToken
;(async () => {
  try {
    L.clog("gpt-capture", '[gpt-capture] Waiting 2s before proactive token fetch...')
    await new Promise(r => setTimeout(r, 2000)) // Wait for page to be ready
    L.clog("gpt-capture", '[gpt-capture] Current token:', (window as any).__gptCapturedToken ? 'captured' : 'not captured')
    if (!(window as any).__gptCapturedToken) {
      // Try multiple session endpoints
      const endpoints = [
        'https://chatgpt.com/api/auth/session',
        'https://chatgpt.com/backend-api/me'
      ]
      for (const endpoint of endpoints) {
        if ((window as any).__gptCapturedToken) break
        L.clog("gpt-capture", '[gpt-capture] Fetching endpoint:', endpoint)
        try {
          const resp = await originalFetch(endpoint, { credentials: 'include' })
          L.clog("gpt-capture", '[gpt-capture] Response status:', resp.status, 'for', endpoint)
          if (resp.ok) {
            const data = await resp.json()
            L.clog("gpt-capture", '[gpt-capture] Response keys:', Object.keys(data || {}))
            if (data?.accessToken) {
              ;(window as any).__gptCapturedToken = data.accessToken
              L.clog("gpt-capture", '[gpt-capture] Captured accessToken, length:', data.accessToken.length)
            } else if (data?.access_token) {
              ;(window as any).__gptCapturedToken = data.access_token
              L.clog("gpt-capture", '[gpt-capture] Captured access_token, length:', data.access_token.length)
            }
          }
        } catch (e) {
          L.clog("gpt-capture", '[gpt-capture] Error fetching', endpoint, ':', e)
        }
      }
      // Also check localStorage
      if (!(window as any).__gptCapturedToken) {
        L.clog("gpt-capture", '[gpt-capture] Checking localStorage...')
        for (const key of Object.keys(localStorage)) {
          if (key.includes('token') || key.includes('auth') || key.includes('session')) {
            const val = localStorage.getItem(key)
            if (val && val.length > 50 && val.length < 5000) {
              L.clog("gpt-capture", '[gpt-capture] Found potential token in localStorage:', key, 'length:', val.length)
              if (val.startsWith('eyJ')) { // JWT tokens start with eyJ
                ;(window as any).__gptCapturedToken = val
                L.clog("gpt-capture", '[gpt-capture] Captured JWT token from localStorage:', key)
                break
              }
            }
          }
        }
      }
    }
    L.clog("gpt-capture", '[gpt-capture] Final token status:', (window as any).__gptCapturedToken ? 'captured' : 'not captured')
  } catch (e) {
    L.clog("gpt-capture", '[gpt-capture] Proactive token fetch error:', e)
  }
})()

L.clog("gpt-capture", '[gpt-capture] Preload script loaded')
