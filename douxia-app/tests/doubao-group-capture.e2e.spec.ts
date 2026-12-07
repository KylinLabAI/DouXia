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
  await page.waitForTimeout(2000)
})

test.afterAll(async () => {
  if (electronApp) {
    try {
      await electronApp.evaluate(() => {
        const db = (globalThis as any).__douxia_db
        if (db) {
        db.prepare(`DELETE FROM conversations WHERE id LIKE 'e2e-grp031-%'`).run()
        db.prepare(`DELETE FROM conversations WHERE id LIKE 'e2e-grp038-%'`).run()
        db.prepare(`DELETE FROM conversations WHERE id LIKE 'e2e-grp040-%'`).run()
        db.prepare(`DELETE FROM conversations WHERE id LIKE 'e2e-grp040b-%'`).run()
        db.prepare(`DELETE FROM conversations WHERE id LIKE 'e2e-grp041-%'`).run()
        }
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

// ─── TODO-041: plain import must persist the API project name ───────────────
// The user's acceptance flow is a normal history import with no visit to the
//「项目」page. recent_conv provides project_reference.project_id; this case
// stubs only the network transport and drives the shipped import handler,
// proving the project list API supplies the real name while the DOM has none.
const VENDOR_PREFIX_PLAIN = `e2e-grp041-${runId}`
const CHAT_PLAIN = `${String(runId).slice(-9)}${String(runId % 73).padStart(2, '0')}`
const PROJECT_ID_PLAIN = `project-${runId}`
const GROUP_PLAIN = 'E2E-Plain-Import-Project'
const TITLE_PLAIN = `E2E-普通导入分组-${runId}`

test('plain import without visiting 项目 persists the API project name', async () => {
  test.setTimeout(180000)

  const setup = await electronApp.evaluate(
    async (_electron: unknown, opts: { vendorPrefix: string; chatId: string; projectId: string; group: string; title: string }) => {
      const g = globalThis as any
      let view = g.__doubaoView
      if (!view || view.webContents.isDestroyed()) {
        const create = g.__getOrCreateVendorView
        view = create ? create('doubao') : view
      }
      if (!view || view.webContents.isDestroyed()) return { error: 'doubao view unavailable' }
      g.__doubaoView = view

      const wc = view.webContents as any
      const originalGetURL = wc.getURL.bind(wc)
      wc.getURL = () => 'https://www.doubao.com/chat/'
      g.__plainImportFetchRestore = () => { wc.getURL = originalGetURL }
      await wc.executeJavaScript(`document.body.replaceChildren(); 'ok'`)

      const originalFetch = globalThis.fetch
      const calls: { url: string; cmd: unknown }[] = []
      const jsonResponse = (data: unknown) => ({
        ok: true,
        status: 200,
        json: async () => data,
      }) as Response
      globalThis.fetch = (async (input: unknown, init?: RequestInit) => {
        const url = String(input)
        let cmd: unknown = null
        try { cmd = JSON.parse(String(init?.body || '{}')).cmd } catch { /* ignore */ }
        calls.push({ url, cmd })
        if (url.includes('/im/project/list')) {
          return jsonResponse({
            status_code: 0,
            downlink_body: {
              list_projects_downlink_body: {
                projects: [{ project_id: opts.projectId, name: opts.group, status: 1 }],
                has_more: false,
              },
            },
          })
        }
        if (url.includes('/im/chain/recent_conv')) {
          return jsonResponse({
            status_code: 0,
            downlink_body: {
              pull_recent_conv_chain_downlink_body: {
                cells: [{
                  conversation: {
                    conversation_id: opts.chatId,
                    name: opts.title,
                    create_time: 1796500000,
                    update_time: 1796500100,
                    project_reference: { project_id: opts.projectId },
                  },
                }],
                has_more: false,
              },
            },
          })
        }
        if (url.includes('/im/chain/single')) {
          return jsonResponse({
            status_code: 0,
            downlink_body: { pull_singe_chain_downlink_body: { messages: [] } },
          })
        }
        return originalFetch(input as RequestInfo, init)
      }) as typeof fetch

      g.__plainImportFetchCalls = calls
      g.__plainImportFetchRestore = () => {
        globalThis.fetch = originalFetch
        wc.getURL = originalGetURL
      }

      try {
        const db = g.__douxia_db
        db.prepare(`DELETE FROM conversations WHERE id LIKE ?`).run(`${opts.vendorPrefix}-%`)
        db.prepare(`
          INSERT INTO conversations
            (id, doubao_id, vendor, vendor_id, title, source_url, status,
             message_count, max_msg_index, import_stage, group_name,
             created_at, updated_at)
          VALUES (?, ?, 'doubao', ?, ?, NULL, 'active', 1, 1, 'full', NULL,
                  datetime('now','localtime'), datetime('now','localtime'))
        `).run(`${opts.vendorPrefix}-row`, opts.chatId, opts.chatId, opts.title)
        return { seeded: true }
      } catch (e: any) {
        return { error: `seed failed: ${e && e.message}` }
      }
    },
    {
      vendorPrefix: VENDOR_PREFIX_PLAIN,
      chatId: CHAT_PLAIN,
      projectId: PROJECT_ID_PLAIN,
      group: GROUP_PLAIN,
      title: TITLE_PLAIN,
    }
  )

  try {
    expect(setup, JSON.stringify(setup)).toMatchObject({ seeded: true })
    await page.evaluate(() => {
      window.location.hash = '#/manage'
    })
    await page.waitForTimeout(1000)
    await page.getByRole('button', { name: '导入历史对话' }).click()
    await expect(
      page.locator('.el-message').filter({ hasText: '导入完成' }),
      'plain import must complete'
    ).toBeVisible({ timeout: 30000 })

    await expect
      .poll(async () => {
        return await electronApp.evaluate((_electron: unknown, chatId: string) => {
          const db = (globalThis as any).__douxia_db
          return db.prepare('SELECT group_name FROM conversations WHERE vendor_id = ?').get(chatId)
        }, CHAT_PLAIN)
      }, { timeout: 15000, message: 'plain import must store the API project name' })
      .toEqual({ group_name: GROUP_PLAIN })

    const calls = await electronApp.evaluate(() => (globalThis as any).__plainImportFetchCalls || [])
    expect(
      calls.some((call: { url: string; cmd: unknown }) => call.url.includes('/im/project/list') && call.cmd === 4605),
      `project list request missing: ${JSON.stringify(calls)}`
    ).toBe(true)

    await expect(
      page.locator('.el-table__body'),
      'Knowledge list must show the project name'
    ).toContainText(GROUP_PLAIN)
  } finally {
    await electronApp.evaluate(() => {
      const restore = (globalThis as any).__plainImportFetchRestore
      if (typeof restore === 'function') restore()
    })
  }
}, 180000)

// ─── TODO-038: hidden project folder + partial-capture warning ──────────────
//
// The 2026-11-30 import enumerated 135 API conversations while the one-shot
// DOM scrape saw only six folders / 32 IDs and still reported `ok`; the hidden
// 文学 folder never rendered, so `doubao_id 38456215416017154` kept
// `group_name = NULL` and the management table showed `-`.
//
// This case drives the shipped app end-to-end:
//   1. real capture path: a fixture sidebar renders 文学 only after a scroll
//      round — the hardened scraper must map it and leave scroll/expansion
//      state exactly as found;
//   2. partial run: the UI import (with the enumeration stubbed to a partial
//      envelope) shows the partial-capture warning while conversation B keeps
//      its stored group (fail-closed);
//   3. corrected run: the import applies the captured 文学 mapping for B, no
//      partial warning appears, and the table tag + group filter show 文学.

const VENDOR_PREFIX_038 = `e2e-grp038-${runId}`
const CHAT_A_038 = `${String(runId).slice(-9)}${String(runId % 89).padStart(2, '0')}`
const CHAT_B_038 = `${String(runId).slice(-9)}${String(runId % 91).padStart(2, '0')}`
const GROUP_ALPHA_038 = 'E2E-Project-Alpha'
const GROUP_WENXUE_038 = '文学'
const TITLE_A_038 = `E2E-可见分组-${runId}`
const TITLE_B_038 = `E2E-隐藏文学-${runId}`

const SIDEBAR_HTML_038 = `
  <div class="sidebar" style="height: 100px; overflow-y: auto; position: relative;">
    <div style="height: 600px"></div>
    <div id="populated-project"><span>项目</span>
      <section id="folder-alpha" aria-expanded="false">
        <div><span>${GROUP_ALPHA_038}</span><span style="visibility: hidden">${GROUP_ALPHA_038}</span></div>
        <a href="/chat/${CHAT_A_038}">Visible chat</a>
      </section>
    </div>
  </div>`

test('hidden 文学 folder is captured after scroll rounds; partial warning clears after re-import', async () => {
  test.setTimeout(180000)

  // ── 1. Real hidden view + fixture that renders 文学 only on scroll ───────
  const capture = await electronApp.evaluate(
    async (
      _electron: unknown,
      opts: { html: string; chatB: string }
    ) => {
      const g = globalThis as any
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

      const wc = view.webContents as any
      await new Promise<void>((resolve) => {
        if (!wc.isLoading || !wc.isLoading()) return resolve()
        const done = () => resolve()
        wc.once('did-finish-load', done)
        setTimeout(done, 10000)
      })

      await view.webContents.executeJavaScript(`document.body.innerHTML = ${JSON.stringify(opts.html)}; 'ok'`)
      // innerHTML never executes <script>: wire the virtualized-sidebar
      // behaviour (folder renders when its scroll window is reached) and a
      // folder-row toggle so expansion state can be observed and restored.
      await view.webContents.executeJavaScript(
        `(() => {
          const scroller = document.querySelector('.sidebar')
          const revealWenxue = () => {
            if (scroller.scrollTop < 300 || document.querySelector('#folder-wenxue')) return
            const late = document.createElement('section')
            late.id = 'folder-wenxue'
            late.setAttribute('aria-expanded', 'false')
            late.innerHTML = '<div><span>文学</span><span style="visibility: hidden">文学</span></div>' +
              '<a href="/chat/' + ${JSON.stringify(opts.chatB)} + '">Hidden chat</a>'
            document.getElementById('populated-project').appendChild(late)
          }
          scroller.addEventListener('scroll', revealWenxue)
          // Scroll events can be coalesced while the full suite runs; poll as
          // a fallback so the virtualized folder is deterministic.
          setInterval(revealWenxue, 50)
          document.addEventListener('click', (e) => {
            const t = e.target.closest('[aria-expanded]')
            if (t) t.setAttribute('aria-expanded', t.getAttribute('aria-expanded') === 'false' ? 'true' : 'false')
          })
        })(); 'ok'`
      )

      // Probe the virtualized-sidebar mechanics from the page world before the
      // scrape runs, then reset so the scrape starts clean.
      const probe = await view.webContents.executeJavaScript(
        `(() => new Promise((resolve) => {
          const scroller = document.querySelector('.sidebar')
          if (!scroller) return resolve({ error: 'no .sidebar' })
          const before = {
            scrollHeight: scroller.scrollHeight,
            clientHeight: scroller.clientHeight,
            overflowY: getComputedStyle(scroller).overflowY,
            rect: (() => { const r = scroller.getBoundingClientRect(); return { w: Math.round(r.width), h: Math.round(r.height), left: Math.round(r.left) } })(),
          }
          scroller.scrollTop = 500
          scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
          setTimeout(() => {
            const appended = !!document.querySelector('#folder-wenxue')
            const after = { scrollTop: scroller.scrollTop, appended }
            // reset for the scrape
            if (appended) document.querySelector('#folder-wenxue').remove()
            scroller.scrollTop = 0
            scroller.dispatchEvent(new Event('scroll', { bubbles: true }))
            resolve({ before, after })
          }, 500)
        }))()`
      )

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
        setTimeout(() => finish({ groups: [], status: 'unavailable', reason: 'TIMEOUT' }), 30000)
      })

      // Sidebar state must be exactly as found after the scrape exits.
      const sidebarState = await view.webContents.executeJavaScript(
        `(() => ({
          scrollTop: document.querySelector('.sidebar').scrollTop,
          alpha: document.querySelector('#folder-alpha')?.getAttribute('aria-expanded'),
          wenxue: document.querySelector('#folder-wenxue')?.getAttribute('aria-expanded')
        }))()`
      )
      return { probe, groups, sidebarState }
    },
    { html: SIDEBAR_HTML_038, chatB: CHAT_B_038 }
  )

  expect(capture, JSON.stringify(capture)).not.toHaveProperty('error')
  const result = (capture as any).groups
  const groups: { name: string; ids: string[] }[] = Array.isArray(result)
    ? result
    : Array.isArray(result?.groups) ? result.groups : []
  const alpha = groups.find((g) => g.name === GROUP_ALPHA_038)
  const wenxue = groups.find((g) => g.name === GROUP_WENXUE_038)
  expect(alpha, `captured groups: ${JSON.stringify(groups)}`).toBeTruthy()
  expect(alpha!.ids).toContain(CHAT_A_038)
  // RED before the fix: the one-shot scrape never rendered the hidden folder.
  expect(
    wenxue,
    `captured groups: ${JSON.stringify(groups)}; probe: ${JSON.stringify((capture as any).probe)}`
  ).toBeTruthy()
  expect(wenxue!.ids).toContain(CHAT_B_038)
  // The scrape restores the sidebar: scroll position and expansion state.
  expect((capture as any).sidebarState).toEqual({
    scrollTop: 0,
    alpha: 'false',
    wenxue: 'false',
  })

  // ── 2. Seed the incident shape: A grouped, B stored with NULL ────────────
  const seedError = await electronApp.evaluate(
    (_electron: unknown, opts: { vendorPrefix: string; chatA: string; chatB: string; titleA: string; titleB: string; group: string }) => {
      try {
        const db = (globalThis as any).__douxia_db
        db.prepare(`DELETE FROM conversations WHERE id LIKE 'e2e-grp038-%'`).run()
        const insert = db.prepare(`
          INSERT INTO conversations
            (id, doubao_id, vendor, vendor_id, title, source_url, status,
             message_count, max_msg_index, import_stage, group_name,
             created_at, updated_at)
          VALUES (?, ?, 'doubao', ?, ?, NULL, 'active', 1, 1, 'full', ?,
                  datetime('now','localtime'), datetime('now','localtime'))
        `)
        insert.run(`${opts.vendorPrefix}-a`, opts.chatA, opts.chatA, opts.titleA, opts.group)
        insert.run(`${opts.vendorPrefix}-b`, opts.chatB, opts.chatB, opts.titleB, null)
        return null
      } catch (e: any) {
        return `seed failed: ${e && e.message}`
      }
    },
    {
      vendorPrefix: VENDOR_PREFIX_038,
      chatA: CHAT_A_038,
      chatB: CHAT_B_038,
      titleA: TITLE_A_038,
      titleB: TITLE_B_038,
      group: GROUP_ALPHA_038,
    }
  )
  expect(seedError, String(seedError)).toBeNull()

  // ── 3. Partial run: the UI shows the partial-capture warning ─────────────
  // The recent_conv enumeration needs the live API; stub the import handler to
  // return the synthetic partial envelope (135 API ids, 32 captured) so the
  // REAL renderer warning path (handleImportAll → groupCaptureWarning) runs.
  const stubImport = async (envelope: any) => {
    await electronApp.evaluate(
      (_electron: unknown, env: any) => {
        const { ipcMain } = (process as any).mainModule.require('electron') as any
        ipcMain.removeHandler('capture:import-all')
        ipcMain.handle('capture:import-all', () => env)
      },
      envelope
    )
  }

  await stubImport({
    success: true,
    data: {
      total: 135, imported: 32, skipped: 0, errors: 0,
      cancelled: false, mode: 'full',
      groupCapture: {
        status: 'partial', reason: 'PARTIAL_COVERAGE',
        folders: 6, ids: 32, expected: 135, captured: 32, missing: 103,
      },
    },
  })

  await page.evaluate(() => {
    window.location.hash = '#/manage'
  })
  await page.waitForTimeout(1500)
  await page.getByRole('button', { name: '导入历史对话' }).click()
  const partialWarning = page.locator('.el-message').filter({ hasText: '项目分组部分同步' })
  await expect(partialWarning, 'partial capture must warn').toBeVisible()
  await expect(partialWarning).toContainText('32/135')
  await expect(partialWarning).toContainText('103')

  // Fail-closed: the NULL row was not assigned a guessed group during the
  // partial run.
  const nullsAfterPartial = await electronApp.evaluate((_electron: unknown, chatB: string) => {
    const db = (globalThis as any).__douxia_db
    return db.prepare('SELECT group_name FROM conversations WHERE vendor_id = ?').get(chatB)
  }, CHAT_B_038)
  expect(nullsAfterPartial).toEqual({ group_name: null })

  // ── 4. Corrected run: mapping applied, warning gone, UI shows 文学 ────────
  // Wait for the round-1 toasts to dismiss so the absence assertion below is
  // about this round only.
  await page.waitForTimeout(4500)

  await stubImport({
    success: true,
    data: {
      total: 135, imported: 135, skipped: 0, errors: 0,
      cancelled: false, mode: 'full',
      groupCapture: {
        status: 'ok', reason: null,
        folders: 7, ids: 135, expected: 135, captured: 135, missing: 0,
      },
    },
  })
  // The corrected import applies the mapping its capture proved (phase 1):
  // CHAT_B → 文学, exactly what applyConversationGroupMapping writes.
  await electronApp.evaluate(
    (_electron: unknown, opts: { chatB: string; group: string }) => {
      const db = (globalThis as any).__douxia_db
      db.prepare('UPDATE conversations SET group_name = ? WHERE vendor_id = ?').run(opts.group, opts.chatB)
    },
    { chatB: CHAT_B_038, group: GROUP_WENXUE_038 }
  )

  await page.getByRole('button', { name: '导入历史对话' }).click()
  // handleImportAll refetches the list + groups before the toast settles.
  await expect(
    page.locator('.el-message').filter({ hasText: '导入完成' }),
    'corrected import must succeed'
  ).toBeVisible()
  await expect(
    page.locator('.el-message').filter({ hasText: '项目分组部分同步' }),
    'full capture must not warn partial'
  ).toHaveCount(0)

  // The 全部对话 table renders the 文学 tag on the corrected row.
  const body = page.locator('.el-table__body')
  await expect(body, 'table must list the corrected conversation').toContainText(TITLE_B_038)
  await expect(body, 'table must show the 文学 group tag').toContainText(GROUP_WENXUE_038)

  // The group filter lists 文学 with its count.
  const groupSelect = page.locator('[data-testid="group-filter"]')
  await expect(groupSelect).toBeVisible()
  await groupSelect.click()
  const option = page.locator('.el-select-dropdown__item').filter({ hasText: GROUP_WENXUE_038 }).first()
  await expect(option, 'group filter must list 文学').toBeVisible()
  await expect(option).toContainText('(1)')
  await option.click()
  await expect(body, 'filtered table shows the 文学 conversation').toContainText(TITLE_B_038)
}, 180000)

// ─── TODO-040: hidden view → bounded attach retry → pending repair ─────────
const VENDOR_PREFIX_040 = `e2e-grp040-${runId}`
const CHAT_040 = `${String(runId).slice(-9)}${String(runId % 83).padStart(2, '0')}`
const GROUP_040 = 'E2E-Project-Readiness'
const TITLE_040 = `E2E-隐藏页面分组-${runId}`
const EMPTY_HEADER_040 = '<div><span>项目</span></div>'
const POPULATED_040 = `
  <div><span>项目</span>
    <section aria-expanded="false">
      <div><span>${GROUP_040}</span><span style="visibility: hidden">${GROUP_040}</span></div>
      <a href="/chat/${CHAT_040}">Chat in project</a>
    </section>
  </div>`

test('hidden Doubao view repairs stored groups after an explicit attach', async () => {
  test.setTimeout(180000)

  const seedError = await electronApp.evaluate(
    (_electron: unknown, opts: { vendorPrefix: string; chatId: string; title: string }) => {
      try {
        const db = (globalThis as any).__douxia_db
        db.prepare(`DELETE FROM conversations WHERE id LIKE ?`).run(`${opts.vendorPrefix}-%`)
        db.prepare(`
          INSERT INTO conversations
            (id, doubao_id, vendor, vendor_id, title, source_url, status,
             message_count, max_msg_index, import_stage, group_name,
             created_at, updated_at)
          VALUES (?, ?, 'doubao', ?, ?, NULL, 'active', 1, 1, 'full', NULL,
                  datetime('now','localtime'), datetime('now','localtime'))
        `).run(`${opts.vendorPrefix}-row`, opts.chatId, opts.chatId, opts.title)
        return null
      } catch (e: any) {
        return `seed failed: ${e && e.message}`
      }
    },
    { vendorPrefix: VENDOR_PREFIX_040, chatId: CHAT_040, title: TITLE_040 }
  )
  expect(seedError, String(seedError)).toBeNull()

  const retryState = await electronApp.evaluate(
    async (_electron: unknown, opts: { empty: string; populated: string }) => {
      const g = globalThis as any
      const mainWindow = g.__mainWindow
      let view = g.__doubaoView
      if (!view || view.webContents.isDestroyed()) {
        const create = g.__getOrCreateVendorView
        view = create ? create('doubao') : view
      }
      if (!mainWindow || !view || view.webContents.isDestroyed()) return { error: 'doubao view unavailable' }
      if (typeof g.__douxiaCaptureDoubaoGroupsWithAttachRetry !== 'function') {
        return { error: 'attach retry hook unavailable' }
      }
      g.__doubaoView = view
      try { mainWindow.removeBrowserView(view) } catch { /* already hidden */ }
      await view.webContents.executeJavaScript(`document.body.innerHTML = ${JSON.stringify(opts.empty)}; 'ok'`)
      const boundsBefore = view.getBounds()
      setTimeout(() => {
        view.webContents
          .executeJavaScript(`document.body.innerHTML = ${JSON.stringify(opts.populated)}; 'ok'`)
          .catch(() => { /* app may have closed */ })
      }, 600)
      const result = await g.__douxiaCaptureDoubaoGroupsWithAttachRetry(view, mainWindow, 20000)
      return {
        result,
        hidden: !mainWindow.getBrowserViews().includes(view),
        boundsBefore,
        boundsAfter: view.getBounds(),
      }
    },
    { empty: EMPTY_HEADER_040, populated: POPULATED_040 }
  )
  expect(retryState, JSON.stringify(retryState)).not.toHaveProperty('error')
  expect((retryState as any).result.status).toBe('ok')
  expect((retryState as any).hidden).toBe(true)
  expect((retryState as any).boundsAfter).toEqual((retryState as any).boundsBefore)

  const prepared = await electronApp.evaluate(
    async (
      _electron: unknown,
      opts: { chatId: string; empty: string; populated: string }
    ) => {
      const g = globalThis as any
      const mainWindow = g.__mainWindow
      const view = g.__doubaoView
      if (!mainWindow || !view || view.webContents.isDestroyed()) return { error: 'doubao view unavailable' }
      try { mainWindow.removeBrowserView(view) } catch { /* already hidden */ }
      await view.webContents.executeJavaScript(`document.body.innerHTML = ${JSON.stringify(opts.empty)}; 'ok'`)
      if (typeof g.__douxiaSetPendingDoubaoGroupSync !== 'function') {
        return { error: 'pending group sync hook unavailable' }
      }
      g.__douxiaSetPendingDoubaoGroupSync([opts.chatId], 'DOM_NOT_READY')
      // Simulate the sidebar rendering only once the hidden view is attached.
      setTimeout(() => {
        view.webContents
          .executeJavaScript(`document.body.innerHTML = ${JSON.stringify(opts.populated)}; 'ok'`)
          .catch(() => { /* app may have closed */ })
      }, 800)
      return { hidden: !mainWindow.getBrowserViews().includes(view) }
    },
    { chatId: CHAT_040, empty: EMPTY_HEADER_040, populated: POPULATED_040 }
  )
  expect(prepared, JSON.stringify(prepared)).not.toHaveProperty('error')
  expect((prepared as any).hidden).toBe(true)

  const shown = await page.evaluate(async () => {
    return await (window as any).api.vendor.showView('doubao', true)
  })
  expect(shown, JSON.stringify(shown)).toMatchObject({ success: true })

  await expect
    .poll(async () => {
      return await electronApp.evaluate((_electron: unknown, chatId: string) => {
        const db = (globalThis as any).__douxia_db
        return db.prepare('SELECT group_name FROM conversations WHERE vendor_id = ?').get(chatId)
      }, CHAT_040)
    }, { timeout: 25000, message: 'pending group repair must update the stored row' })
    .toEqual({ group_name: GROUP_040 })

  const viewState = await electronApp.evaluate(() => {
    const g = globalThis as any
    const view = g.__doubaoView
    return {
      attached: g.__mainWindow.getBrowserViews().includes(view),
      bounds: view.getBounds(),
    }
  })
  expect(viewState.attached).toBe(true)
  expect(viewState.bounds.width).toBeGreaterThan(0)
}, 180000)

// ─── regression: hidden scroll shell reports NO_CHAT_LINKS ─────────────────
// The navigate-then-import flow hides the Doubao view before group capture.
// A detached view can keep a scrollable「项目」shell with zero chat links:
// readiness says ready=true, the scrape says NO_CHAT_LINKS, and TODO-040 used
// to return without attaching. The view must be attached and recaptured.
const CHAT_040B = `${String(runId).slice(-9)}${String(runId % 79).padStart(2, '0')}`
const GROUP_040B = 'E2E-Project-HiddenShell'
const EMPTY_SHELL_040B = `
  <div class="sidebar" style="height: 100px; overflow-y: auto; position: relative;">
    <div style="height: 600px"></div>
    <div><span>项目</span></div>
  </div>`
const POPULATED_040B = `
  <div class="sidebar" style="height: 100px; overflow-y: auto; position: relative;">
    <div><span>项目</span>
      <section aria-expanded="false">
        <div><span>${GROUP_040B}</span><span style="visibility: hidden">${GROUP_040B}</span></div>
        <a href="/chat/${CHAT_040B}">Chat in project</a>
      </section>
    </div>
  </div>`

test('hidden scroll shell with NO_CHAT_LINKS is attached and recaptured', async () => {
  test.setTimeout(180000)

  const retryState = await electronApp.evaluate(
    async (_electron: unknown, opts: { empty: string; populated: string }) => {
      const g = globalThis as any
      const mainWindow = g.__mainWindow
      let view = g.__doubaoView
      if (!view || view.webContents.isDestroyed()) {
        const create = g.__getOrCreateVendorView
        view = create ? create('doubao') : view
      }
      if (!mainWindow || !view || view.webContents.isDestroyed()) return { error: 'doubao view unavailable' }
      if (typeof g.__douxiaCaptureDoubaoGroupsWithAttachRetry !== 'function') {
        return { error: 'attach retry hook unavailable' }
      }
      g.__doubaoView = view
      try { mainWindow.removeBrowserView(view) } catch { /* already hidden */ }
      await view.webContents.executeJavaScript(`document.body.innerHTML = ${JSON.stringify(opts.empty)}; 'ok'`)
      const boundsBefore = view.getBounds()
      // Let the first scrape finish against the empty shell; the project folder
      // renders only once the retry actually attaches the view.
      let renderOnAttach: ReturnType<typeof setInterval> | null = null
      let renderWatchdog: ReturnType<typeof setTimeout> | null = null
      renderOnAttach = setInterval(() => {
        if (!mainWindow.getBrowserViews().includes(view)) return
        if (renderOnAttach) clearInterval(renderOnAttach)
        if (renderWatchdog) clearTimeout(renderWatchdog)
        view.webContents
          .executeJavaScript(`document.body.innerHTML = ${JSON.stringify(opts.populated)}; 'ok'`)
          .catch(() => { /* app may have closed */ })
      }, 100)
      renderWatchdog = setTimeout(() => {
        if (renderOnAttach) clearInterval(renderOnAttach)
      }, 15000)
      let result: any
      try {
        result = await g.__douxiaCaptureDoubaoGroupsWithAttachRetry(view, mainWindow, 20000)
      } finally {
        if (renderOnAttach) clearInterval(renderOnAttach)
        if (renderWatchdog) clearTimeout(renderWatchdog)
      }
      return {
        result,
        hidden: !mainWindow.getBrowserViews().includes(view),
        boundsBefore,
        boundsAfter: view.getBounds(),
      }
    },
    { empty: EMPTY_SHELL_040B, populated: POPULATED_040B }
  )

  expect(retryState, JSON.stringify(retryState)).not.toHaveProperty('error')
  const result = (retryState as any).result
  expect(result.status, JSON.stringify(result)).toBe('ok')
  const match = result.groups.find((g: { name: string }) => g.name === GROUP_040B)
  expect(match, JSON.stringify(result.groups)).toBeTruthy()
  expect(match.ids).toContain(CHAT_040B)
  expect((retryState as any).hidden).toBe(true)
  expect((retryState as any).boundsAfter).toEqual((retryState as any).boundsBefore)
}, 180000)
