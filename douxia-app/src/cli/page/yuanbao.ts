/**
 * Playwright page bundle (yuanbao) — exposes the shared DOM scrapers as
 * window.__douxiaCapture so src/cli/headless.ts can drive them without the
 * Electron preload. Built to out/cli/capture-yuanbao.js.
 */
import { scrapeCurrentConversation, scrollAndScrapeSidebar } from '../../shared/yuanbao-import'

;(globalThis as Record<string, unknown>).__douxiaCapture = {
  scrapeCurrentConversation,
  scrollAndScrapeSidebar
}

export {}
