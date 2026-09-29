/**
 * Playwright page bundle (deepseek) — exposes the shared DOM scrapers as
 * window.__douxiaCapture so src/cli/headless.ts can drive them without the
 * Electron preload. Built to out/cli/capture-deepseek.js.
 */
import { scrapeCurrentConversation, scrapeSidebarConversations } from '../../shared/deepseek-import'

;(globalThis as Record<string, unknown>).__douxiaCapture = {
  scrapeCurrentConversation,
  scrapeSidebarConversations
}

export {}
