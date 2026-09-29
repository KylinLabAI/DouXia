/**
 * Playwright page bundle (gpt) — exposes the shared DOM scrapers as
 * window.__douxiaCapture so src/cli/headless.ts can drive them without the
 * Electron preload. Built to out/cli/capture-gpt.js.
 */
import {
  scrapeCurrentConversation,
  scrapeMessagesViaScroll,
  scrapeSidebarConversations
} from '../../shared/gpt-import'

;(globalThis as Record<string, unknown>).__douxiaCapture = {
  scrapeCurrentConversation,
  scrapeSidebarConversations,
  scrapeMessagesViaScroll
}

export {}
