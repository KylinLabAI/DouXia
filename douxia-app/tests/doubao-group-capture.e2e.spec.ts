/**
 * TODO-031 E2E: the Doubao「项目」group must survive a real sidebar DOM where
 * an empty exact-label header appears before the populated one.
 *
 * Unlike the TODO-029 source/log assertions, this drives the shipped app's
 * real group-capture path: inject the representative sidebar into the hidden
 * Doubao BrowserView, dispatch the same `capture:list-groups` IPC the importer
 * uses, then assert the captured folder maps to a persisted conversation and
 * is rendered in the conversation list's 分组 column.
 *
 * Run: npm run test:e2e   (builds ./out then `playwright test`)
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'

let electronApp: ElectronApplication
let page: Page

const runId = Date.now()
const VENDOR_PREFIX = `e2e-grp031-${runId}`
const CHAT_ID = `${String(runId).slice(-9)}${String(runId % 97).padStart(2, '0')}`
const GROUP = 'E2E-Project-Alpha'
const TITLE = `E2E-分组导入-${runId}`

const SIDEBAR_HTML = `
  <div>
    <div id="empty-project"><span>项目</span><span> hint</span></div>
    <div id="populated-project"><span>项目</span>
      <section aria-expanded="false">
        <div><span>${GROUP}</span><span style="visibility: hidden">${GROUP}</span></div>
        <a href="/chat/${CHAT_ID}">Chat in project</a>
      </section>
    </div>
  </div>`

test.beforeAll(async () => {
  electronApp = await electron.launch({
    args: [join(__dirname, '../out/main/index.js')],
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
  await page.waitForTimeout(2000)
})

test.afterAll(async () => {
  if (electronApp) {
    try {
      await electronApp.evaluate(() => {
        const db = (globalThis as any).__douxia_db
        if (db) db.prepare(`DELETE FROM conversations WHERE id LIKE 'e2e-grp031-%'`).run()
      })
    } catch {
      // best-effort cleanup
    }
    await electronApp.close()
  }
})

test('empty 项目 label does not hide the populated project group', async () => {
  test.setTimeout(120000)

  // ── 1. Real hidden view + real capture IPC over the representative DOM ──
  const capture = await electronApp.evaluate(
    async (_electron: unknown, html: string) => {
      const g = globalThis as any
      // Playwright evaluates inside the ESM main bundle: neither `require` nor
      // dynamic import is available there, but the main module is reachable.
      const { ipcMain } = (process as any).mainModule.require('electron') as any
      let view = g.__doubaoView
      for (let i = 0; i < 20 && (!view || view.webContents.isDestroyed()); i++) {
        const create = g.__getOrCreateVendorView
        view = create ? create('doubao') : view
        if (view && !view.webContents.isDestroyed()) {
          g.__doubaoView = view
          break
        }
        await new Promise((r) => setTimeout(r, 500))
      }
      if (!view || view.webContents.isDestroyed()) return { error: 'doubao view unavailable' }

      // A freshly created view starts a navigation that is not awaited by the
      // factory; injecting before it commits would let the real page overwrite
      // the fixture mid-scrape. Wait for dom-ready, with a bounded fallback.
      const wc = view.webContents as any
      await new Promise<void>((resolve) => {
        if (!wc.isLoading || !wc.isLoading()) return resolve()
        const done = () => resolve()
        wc.once('did-finish-load', done)
        setTimeout(done, 10000)
      })

      await view.webContents.executeJavaScript(`document.body.innerHTML = ${JSON.stringify(html)}; 'ok'`)

      // TODO-037: the preload now returns {groups, status, reason}, not a bare
      // array, so the importer can explain why a capture did not happen.
      const groups = await new Promise<any>((resolve) => {
        let done = false
        const finish = (value: any) => {
          if (done) return
          done = true
          ipcMain.removeListener('capture:groups-result', listener)
          resolve(value || { groups: [], status: 'unavailable', reason: 'NO_CHAT_LINKS' })
        }
        const listener = (_e: unknown, value: any) => finish(value)
        ipcMain.on('capture:groups-result', listener)
        view.webContents.send('capture:list-groups')
        setTimeout(() => finish({ groups: [], status: 'unavailable', reason: 'TIMEOUT' }), 20000)
      })
      return { groups }
    },
    SIDEBAR_HTML
  )

  expect(capture, JSON.stringify(capture)).not.toHaveProperty('error')
  const result = (capture as any).groups
  const groups: { name: string; ids: string[] }[] = Array.isArray(result)
    ? result
    : Array.isArray(result?.groups) ? result.groups : []
  const match = groups.find((g) => g.name === GROUP)
  expect(match, `captured groups: ${JSON.stringify(groups)}`).toBeTruthy()
  expect(match!.ids).toContain(CHAT_ID)

  // ── 2. Persist the captured group for the matching conversation ─────────
  const seedError = await electronApp.evaluate(
    (_electron: unknown, opts: { vendorId: string; chatId: string; title: string; group: string }) => {
      try {
        const db = (globalThis as any).__douxia_db
        db.prepare(`DELETE FROM conversations WHERE id LIKE 'e2e-grp031-%'`).run()
        db.prepare(`
          INSERT INTO conversations
            (id, doubao_id, vendor, vendor_id, title, source_url, status,
             message_count, max_msg_index, import_stage, group_name,
             created_at, updated_at)
          VALUES (?, ?, 'doubao', ?, ?, NULL, 'active', 1, 1, 'full', NULL,
                  datetime('now','localtime'), datetime('now','localtime'))
        `).run(opts.vendorId, opts.chatId, opts.chatId, opts.title)
        // Same first-wins mapping the importer applies to requestVendorGroups().
        db.prepare('UPDATE conversations SET group_name = ? WHERE vendor_id = ?').run(opts.group, opts.chatId)
        return null
      } catch (e: any) {
        return `seed failed: ${e && e.message}`
      }
    },
    { vendorId: VENDOR_PREFIX, chatId: CHAT_ID, title: TITLE, group: GROUP }
  )
  expect(seedError, String(seedError)).toBeNull()

  // ── 3. Assert the stored value through the public IPC and the UI ────────
  const filtered = (await page.evaluate(async (group: string) => {
    return await (window as any).api.conversations.list({ page: 1, pageSize: 50, group })
  }, GROUP)) as any
  expect(filtered.success, JSON.stringify(filtered)).toBe(true)
  expect(filtered.data.items.length).toBe(1)
  expect(filtered.data.items[0].group_name).toBe(GROUP)
  expect(filtered.data.items[0].title).toBe(TITLE)

  await page.evaluate(() => {
    window.location.hash = '#/manage'
  })
  await page.waitForTimeout(1500)
  const body = page.locator('.el-table__body')
  await expect(body, 'persisted group tag must be rendered').toContainText(GROUP)
  await expect(body, 'imported conversation must be listed').toContainText(TITLE)
}, 120000)
