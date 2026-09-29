/**
 * Playwright page bundle (doubao) — exposes the shared DOM scrapers as
 * window.__douxiaCapture so src/cli/headless.ts can drive them without the
 * Electron preload. Built to out/cli/capture-doubao.js.
 */
import {
  abortGroupScrape,
  scrapeCurrentConversation,
  scrapeProjectGroups,
  scrollAndScrapeSidebar
} from '../../shared/doubao-import'

;(globalThis as Record<string, unknown>).__douxiaCapture = {
  scrapeCurrentConversation,
  scrollAndScrapeSidebar,
  scrapeProjectGroups,
  abortGroupScrape
}

export {}
