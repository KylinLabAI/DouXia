/**
 * DeepSeek page-side extraction (moved from
 * src/preload/deepseek-capture.ts) — TODO-003 capture decoupling. The
 * TODO-001 attachment collection rides along here so the GUI preload and the
 * CLI share it.
 *
 * DeepSeek's real capture path is API interception (history_messages) plus the
 * Bearer token capture, which stays in the preload because it is bound to
 * `ipcRenderer.send`. These DOM helpers are the documented fallback and the
 * only path available to the CLI headless import — a known limitation.
 *
 * No Electron / Node imports; nothing touches the DOM at module scope — callers
 * must run in a browser context (preload or injected page bundle).
 */
import * as L from './logger'
import { collectAttachmentsFromDom, type AttachmentCandidate } from './message-attachments'

export function scrapeSidebarConversations(): { id: string; title: string }[] {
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

export function scrapeCurrentConversation(): { id: string; title: string; url: string; messages: { role: string; content: string; attachments: AttachmentCandidate[] }[] } | null {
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
