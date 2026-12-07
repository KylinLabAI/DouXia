/**
 * TODO-030 E2E: a Chinese keyword that is only a substring of a message must
 * still find its conversation through the conversation-list search box.
 *
 * The defect was in the full-text index, not in the UI or the IPC contract:
 * FTS5's default tokenizer kept a space-free Chinese sentence as one token, so
 * a partial phrase matched nothing while the whole sentence matched. This test
 * drives the shipped app through the real UI and asserts at the visible row
 * level, so it fails on the default tokenizer and passes after the trigram
 * migration (TODO-030 migration v9).
 *
 * Run: npm run test:e2e   (builds ./out then `playwright test`)
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'

let electronApp: ElectronApplication
let page: Page

const runId = Date.now()
const VENDOR_PREFIX = `e2e-zh-${runId}`
const TITLE_MATCH = `E2E-中文搜索命中-${runId}`
const TITLE_OTHER = `E2E-中文搜索无关-${runId}`
const SENTENCE = '中文全文搜索需要支持部分关键词匹配'
const PARTIAL = '部分关键'

test.beforeAll(async () => {
  electronApp = await electron.launch({
    args: ['--no-sandbox', join(__dirname, '../out/main/index.js')],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    },
  })
  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
})

test.afterAll(async () => {
  if (electronApp) {
    try {
      await electronApp.evaluate(() => {
        const db = (globalThis as any).__douxia_db
        if (db) db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-zh-%'").run()
      })
    } catch {
      // ignore — cleanup is best-effort
    }
    await electronApp.close()
  }
})

test('Chinese partial keyword finds the message through the conversation list', async () => {
  test.setTimeout(120000)

  // ── 1. Seed exactly what an import writes: conversation + message. ──────
  const seedError = await electronApp.evaluate(
    (_electron: unknown, opts: {
      prefix: string; titleMatch: string; titleOther: string; sentence: string
    }) => {
      try {
        const db = (globalThis as any).__douxia_db
        db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-zh-%'").run()
        const insertConv = db.prepare(`
          INSERT INTO conversations
            (id, doubao_id, vendor, vendor_id, title, source_url, status,
             message_count, max_msg_index, import_stage,
             created_at, updated_at)
          VALUES (?, ?, 'doubao', ?, ?, NULL, 'active', 1, 1, 'full',
                  datetime('now','localtime'), datetime('now','localtime'))
        `)
        const insertMsg = db.prepare(`
          INSERT INTO messages (id, conversation_id, role, content, seq_order, created_at)
          VALUES (?, ?, 'user', ?, 0, datetime('now','localtime'))
        `)
        const convMatch = `${opts.prefix}-match`
        const convOther = `${opts.prefix}-other`
        insertConv.run(convMatch, convMatch, convMatch, opts.titleMatch)
        insertMsg.run(`${opts.prefix}-msg-match`, convMatch, opts.sentence)
        insertConv.run(convOther, convOther, convOther, opts.titleOther)
        insertMsg.run(`${opts.prefix}-msg-other`, convOther, '今天天气不错')
        return null
      } catch (e: any) {
        return `seed failed: ${e && e.message} | code=${e && e.code}`
      }
    },
    {
      prefix: VENDOR_PREFIX,
      titleMatch: TITLE_MATCH,
      titleOther: TITLE_OTHER,
      sentence: SENTENCE
    }
  )
  expect(seedError, String(seedError)).toBeNull()

  // ── 2. Search through the real toolbar input (300 ms debounce). ─────────
  await page.evaluate(() => {
    window.location.hash = '#/manage'
  })
  await page.waitForTimeout(1500)

  const searchInput = page.locator('.toolbar .el-input input').first()
  await expect(searchInput, 'conversation search input must be visible').toBeVisible()

  await searchInput.fill(PARTIAL)
  await page.waitForTimeout(1200)

  const body = page.locator('.el-table__body')
  await expect(body, 'partial Chinese keyword must surface the owning conversation')
    .toContainText(TITLE_MATCH)
  await expect(body, 'non-matching conversation must stay filtered out')
    .not.toContainText(TITLE_OTHER)

  // ── 3. The full sentence still matches (contract not regressed). ────────
  await searchInput.fill(SENTENCE)
  await page.waitForTimeout(1200)
  await expect(body, 'full sentence must still match').toContainText(TITLE_MATCH)
  await expect(body, 'non-matching conversation must stay filtered out')
    .not.toContainText(TITLE_OTHER)
}, 120000)
