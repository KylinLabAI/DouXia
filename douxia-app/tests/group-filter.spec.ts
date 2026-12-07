/**
 * TODO-002 E2E: keep the platform-side group (豆包「项目」/ Yuanbao "Group")
 * on import, then filter the conversation list by that group.
 *
 * The group a conversation belongs to is captured during import and persisted
 * as `conversations.group_name` (migration v6). This test drives the shipped
 * app through the IPC bridge the UI uses:
 *   1. seeds two conversations exactly as an import would write them
 *      (one carrying a group, one without) through the running app's DB handle,
 *   2. asserts `conversations:groups` exposes the group for the filter dropdown,
 *   3. asserts `conversations:list` filters by group,
 *   4. drives the real toolbar UI: pick the group → only that row is listed
 *      and its group tag is rendered.
 *
 * Capture itself (the「项目」/Group DOM scrape) needs a logged-in live platform
 * and is covered by the unit/DB tests + manual verification — see TODO-002.
 *
 * Run: npm run test:e2e   (builds ./out then `npx playwright test`)
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'

let electronApp: ElectronApplication
let page: Page

const runId = Date.now()
const GROUP = `E2E分组-${runId}`
const TITLE_IN_GROUP = `E2E-seed-in-group-${runId}`
const TITLE_NO_GROUP = `E2E-seed-no-group-${runId}`
const VENDOR_A = `e2e-grp-a-${runId}`
const VENDOR_B = `e2e-grp-b-${runId}`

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
    // Always drop the seeded rows (and any leftovers from a crashed run) from
    // the real app DB before the window closes.
    try {
      await electronApp.evaluate(() => {
        const db = (globalThis as any).__douxia_db
        if (db) db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-grp-%'").run()
      })
    } catch {
      // ignore — cleanup is best-effort
    }
    await electronApp.close()
  }
})

test('group capture: group_name persists, list filters by group in UI', async () => {
  test.setTimeout(120000)

  // ── 1. Migration v6 must have added the group_name column ──────────────
  const userVersion = await electronApp.evaluate(() => {
    const db = (globalThis as any).__douxia_db
    return db ? (db.pragma('user_version', { simple: true }) as number) : -1
  })
  expect(userVersion, 'conversations.group_name requires schema v6').toBeGreaterThanOrEqual(6)

  // ── 2. Seed exactly what an import would write ─────────────────────────
  const seedError = await electronApp.evaluate(
    (_electron: unknown, opts: { vendorA: string; vendorB: string; titleA: string; titleB: string; group: string }) => {
      try {
        const db = (globalThis as any).__douxia_db
        db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-grp-%'").run()
        const insert = db.prepare(`
          INSERT INTO conversations
            (id, doubao_id, vendor, vendor_id, title, source_url, status,
             message_count, max_msg_index, import_stage, group_name,
             created_at, updated_at)
          VALUES (?, ?, 'doubao', ?, ?, NULL, 'active',
                  1, 1, 'full', ?,
                  datetime('now','localtime'), datetime('now','localtime'))
        `)
        insert.run(opts.vendorA, opts.vendorA, opts.vendorA, opts.titleA, opts.group)
        insert.run(opts.vendorB, opts.vendorB, opts.vendorB, opts.titleB, null)
        return null
      } catch (e: any) {
        return `seed failed: ${e && e.message} | code=${e && e.code}`
      }
    },
    { vendorA: VENDOR_A, vendorB: VENDOR_B, titleA: TITLE_IN_GROUP, titleB: TITLE_NO_GROUP, group: GROUP }
  )
  expect(seedError, String(seedError)).toBeNull()

  // ── 3. The group is exposed for the filter dropdown ────────────────────
  const groups = (await page.evaluate(async () => {
    return await (window as any).api.conversations.groups()
  })) as any
  expect(groups.success, JSON.stringify(groups)).toBe(true)
  const entry = (groups.data || []).find((g: any) => g.group_name === GROUP)
  expect(entry, `group ${GROUP} missing from conversations:groups`).toBeTruthy()
  expect(entry.count).toBe(1)

  // ── 4. listConversations filters by group ──────────────────────────────
  const filtered = (await page.evaluate(async (group: string) => {
    return await (window as any).api.conversations.list({ page: 1, pageSize: 50, group })
  }, GROUP)) as any
  expect(filtered.success, JSON.stringify(filtered)).toBe(true)
  expect(filtered.data.items.length).toBe(1)
  expect(filtered.data.items[0].title).toBe(TITLE_IN_GROUP)
  expect(filtered.data.items[0].group_name).toBe(GROUP)

  // ── 5. Drive the real toolbar UI ───────────────────────────────────────
  // Hash navigation keeps the test independent of the active UI language.
  await page.evaluate(() => {
    window.location.hash = '#/manage'
  })
  await page.waitForTimeout(1500)

  // Toolbar group filter, targeted by test id so a toolbar reorder can't break it.
  const groupSelect = page.locator('[data-testid="group-filter"]')
  await expect(groupSelect, 'group filter select must be in the toolbar').toBeVisible()
  await groupSelect.click()
  const option = page.locator('.el-select-dropdown__item').filter({ hasText: GROUP }).first()
  await expect(option).toBeVisible()
  await option.click()

  // Retryable assertions: they wait for the refetch instead of a fixed sleep.
  const body = page.locator('.el-table__body')
  await expect(body).toBeVisible()
  await expect(body, 'group tag must be rendered').toContainText(GROUP)
  await expect(body, 'grouped seed row must be listed').toContainText(TITLE_IN_GROUP)
  await expect(body, 'ungrouped row must be filtered out').not.toContainText(TITLE_NO_GROUP)

  // ── 6. Without the filter both rows are listed again ───────────────────
  // Reload wipes the store (so filterGroup is empty), then re-enter the list.
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
  await page.evaluate(() => {
    window.location.hash = '#/manage'
  })

  const restored = page.locator('.el-table__body')
  await expect(restored, 'grouped row is listed without a group filter').toContainText(TITLE_IN_GROUP)
  await expect(restored, 'ungrouped row is listed without a group filter').toContainText(TITLE_NO_GROUP)
}, 120000)
