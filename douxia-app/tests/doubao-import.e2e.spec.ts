/**
 * REAL end-to-end import test for Doubao (no mocking).
 *
 * Drives the shipped app exactly like an end-user: it launches the built
 * binary (already authenticated via the cached Doubao session), triggers a
 * full history import through the same IPC bridge the UI uses, and then
 * asserts the persisted result against the two reported regressions:
 *   1. ALL conversations are imported (pagination fix — not capped at ~21/50).
 *   2. No conversation title is a raw JSON/config blob (title sanitization).
 *   3. Imported conversations carry real (2026) last-message timestamps.
 *
 * Requires the app to be logged into Doubao (cached secret). Run:
 *   npm run test:e2e   (builds ./out then `npx playwright test`)
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'

let electronApp: ElectronApplication
let page: Page

test.beforeAll(async () => {
  electronApp = await electron.launch({
    args: ['--no-sandbox', join(__dirname, '../out/main/index.js')],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      // This spec imports the live Doubao account, whose browser session/cookies
      // live in the real userData (the only place they exist). An empty value
      // opts out of the scratch profile; the window is still hidden (TODO-027).
      DOUXIA_E2E_USER_DATA: '',
    },
  })
  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)
})

test.afterAll(async () => {
  if (electronApp) await electronApp.close()
})

test('Doubao import: count, titles, and timestamps', async () => {
  test.setTimeout(600000)

  // Trigger the exact import the UI button invokes. 'titles' mode is fast (no
  // per-conversation navigation) yet still exercises the blob-sanitization and
  // upsert-overwrite fix, and writes real API timestamps.
  const result = await page.evaluate(async () => {
    return await (window as any).api.capture.importAll('titles')
  }) as any

  expect(result).toBeTruthy()
  const data = result.data ?? result
  // A successful import reports a positive total; an unauthenticated session
  // returns NO_CONVERSATIONS, which is a real failure signal here.
  expect(data.total ?? data.imported, `import result: ${JSON.stringify(result).slice(0, 200)}`).toBeGreaterThan(100)

  // Pull back the persisted conversations and verify the reported regressions
  // are fixed. The list API is paginated; request a large page.
  const list = await page.evaluate(async () => {
    return await (window as any).api.conversations.list({ page: 1, pageSize: 2000, status: 'active' })
  }) as any

  expect(list.success).toBe(true)
  const items = (list.data?.items || []) as Array<{ title?: string; updated_at?: string }>
  expect(items.length).toBeGreaterThan(100)

  // (1) No title is a raw JSON/config blob — including pasted configs wrapped
  // in quotes (e.g. `" { "hooks": ... }`). Mirrors normalizeConversationTitle.
  const isJsonBlob = (t: string): boolean => {
    const s = t.trim()
    if (s.startsWith('{') || s.startsWith('[')) return true
    if (s.startsWith('"')) {
      const inner = s.slice(1).trimStart()
      if (inner.startsWith('{') || inner.startsWith('[')) return true
    }
    return false
  }
  const blobTitles = items.filter((c) => isJsonBlob(c.title || ''))
  expect(blobTitles.length, `found ${blobTitles.length} JSON-blob titles, e.g. ${JSON.stringify(blobTitles.slice(0, 3))}`).toBe(0)

  // (1b) No title is a bare URL — shared-link conversations (e.g. 知乎 / 微信公众号
  // 分享链接) must resolve to the real article/link title via the conversation/info
  // API (cmd 1110), never the raw share URL scraped from the first message.
  const isBareUrl = (t: string): boolean => /^https?:\/\/\S+$/i.test(t.trim())
  const urlTitles = items.filter((c) => isBareUrl(c.title || ''))
  expect(urlTitles.length, `found ${urlTitles.length} URL titles, e.g. ${JSON.stringify(urlTitles.slice(0, 3))}`).toBe(0)

  // (2) Real (2026) timestamps are present — not the import time.
  const realTs = items.filter((c) => /^2026-/.test(c.updated_at || ''))
  expect(realTs.length, `only ${realTs.length}/${items.length} have a 2026 timestamp`).toBeGreaterThan(items.length * 0.5)
}, 600000)
