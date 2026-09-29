/**
 * ChatGPT page-side extraction (moved from src/preload/gpt-capture.ts) —
 * TODO-003 capture decoupling.
 *
 * ChatGPT's primary capture path is API interception (mapping responses),
 * which stays in the preload because it is bound to `ipcRenderer.send`; the
 * DOM helpers below are the fallback used when nothing was intercepted.
 *
 * No Electron / Node imports; nothing touches the DOM at module scope — callers
 * must run in a browser context (preload or injected page bundle).
 */
import * as L from './logger'
import { collectAttachmentsFromDom, type AttachmentCandidate } from './message-attachments'

export function scrapeSidebarConversations(): { id: string; title: string }[] {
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

export function scrapeCurrentConversation(): { id: string; title: string; url: string; messages: { role: string; content: string; attachments: AttachmentCandidate[] }[] } | null {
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

/**
 * DOM fallback used when no intercepted messages exist: scroll the thread so
 * ChatGPT lazy-renders the history, then scrape what is visible.
 * (Moved verbatim out of the preload's `capture:get-intercepted-messages`
 * handler.)
 */
export async function scrapeMessagesViaScroll(): Promise<{ role: string; content: string; attachments: AttachmentCandidate[] }[]> {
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
  return result ? result.messages : []
}
