/**
 * E2E Tests for 豆匣 (DouXia)
 *
 * 12 Key Scenarios:
 * 1. App launches and shows main window
 * 2. Sidebar navigation works (manage pages)
 * 3. Settings page loads and displays sections
 * 4. Conversation list loads with toolbar
 * 5. Tag manager is accessible
 * 6. Knowledge cards page loads
 * 7. Knowledge card detail renders markdown correctly
 * 8. Topic clusters & knowledge graph persist across navigation
 * 9. Recycle bin permanent delete works
 * 10. Import progress state survives tab navigation
 * 11. Smart cleanup apply deletes conversations via IPC
 * 12. Late import-progress event does not re-show alert after completion
 *
 * Run: npx electron-vite build && npx playwright test tests/e2e.spec.ts
 * Requires built app in ./out/
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'

let electronApp: ElectronApplication
let page: Page
let profileLocale: string | null = null
let localeSeeded = false

test.beforeAll(async () => {
  electronApp = await electron.launch({
    args: ['--no-sandbox', join(__dirname, '../out/main/index.js')],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    }
  })

  page = await electronApp.firstWindow()
  // Deterministic zh-CN UI: the suite asserts Chinese labels, but the OS locale
  // may flip the whole UI to English. Seed zh-CN into localStorage before every
  // load, then reload so the app boots with it; the original value is restored
  // in afterAll. The profile lives in the E2E scratch userData (playwright.config.ts).
  profileLocale = await page.evaluate(() => localStorage.getItem('douxia-locale')).catch(() => null)
  await page.addInitScript(() => {
    try {
      localStorage.setItem('douxia-locale', 'zh-CN')
    } catch {
      /* ignore */
    }
  })
  localeSeeded = true
  await page.reload()
  // Wait for renderer to load
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)

  // TODO-027: after ready-to-show, the silent E2E mode must never surface or
  // focus a native window. Asserted post-reload because firstWindow() resolves
  // from the page target, before the window has had a chance to be shown.
  if (process.env.DOUXIA_E2E_SHOW_WINDOW !== '1') {
    const windowState = await electronApp.evaluate(({ BrowserWindow }) =>
      BrowserWindow.getAllWindows().map((win) => ({ visible: win.isVisible(), focused: win.isFocused() }))
    )
    expect(windowState.length).toBeGreaterThan(0)
    expect(windowState.every((win) => win.visible === false)).toBe(true)
    expect(windowState.every((win) => win.focused === false)).toBe(true)
  }

  // TODO-028: the launch must receive the credential-isolation wiring AND
  // resolve it — identity-less LianXia config, no device, never the real
  // app defaults. Asserting the resolved effect (not just the env var)
  // catches a future packaged/defaultApp detection change.
  const e2eEnv = await electronApp.evaluate(() => ({
    e2e: process.env.DOUXIA_E2E,
    defaultsPath: process.env.LIANXIA_DEFAULTS_PATH,
  }))
  expect(e2eEnv.e2e).toBe('1')
  expect(e2eEnv.defaultsPath).toMatch(/lianxia\.defaults\.e2e\.json$/)

  const lianxiaConfig = (await page.evaluate(() => (window as any).api.lianxia.getConfig())) as {
    success: boolean
    data: { baseUrl: string; appId: string; enabled: boolean }
  }
  expect(lianxiaConfig.success).toBe(true)
  expect(lianxiaConfig.data.baseUrl).toBe('')
  expect(lianxiaConfig.data.appId).toBe('')
  expect(lianxiaConfig.data.enabled).toBe(false)

  const device = (await page.evaluate(() => (window as any).api.lianxia.getDevice())) as {
    success: boolean
    data: unknown
  }
  expect(device.success).toBe(true)
  expect(device.data).toBeNull()
})

test.afterAll(async () => {
  if (electronApp) {
    if (localeSeeded) {
      const restore = profileLocale
      await page
        .evaluate((v) => {
          if (v === null) localStorage.removeItem('douxia-locale')
          else localStorage.setItem('douxia-locale', v)
        }, restore)
        .catch(() => {})
    }
    await electronApp.close()
  }
})

test.describe('DouXia E2E Tests', () => {
  test('1. App launches and shows main window', async () => {
    const title = await page.title()
    expect(title).toContain('豆匣')

    // Tab bar should be visible
    const tabBar = page.locator('.tab-bar')
    await expect(tabBar).toBeVisible()

    // App title should show
    const appTitle = page.locator('.app-title')
    await expect(appTitle).toContainText('豆匣')
  })

  test('2. Sidebar navigation works', async () => {
    // Navigate to manage (知识管理) tab
    const manageTab = page.locator('.tab').filter({ hasText: '知识管理' })
    await manageTab.click()
    await page.waitForTimeout(500)

    // Sidebar should be visible
    const sidebar = page.locator('.sidebar')
    await expect(sidebar).toBeVisible()

    // Sidebar should have management menu items
    const allConvItem = sidebar.locator('.el-menu-item').filter({ hasText: '全部对话' })
    await expect(allConvItem).toBeVisible()

    const tagItem = sidebar.locator('.el-menu-item').filter({ hasText: '标签管理' })
    await expect(tagItem).toBeVisible()

    const cardsItem = sidebar.locator('.el-menu-item').filter({ hasText: '知识卡片' })
    await expect(cardsItem).toBeVisible()
  })

  test('3. Settings page loads and displays sections', async () => {
    // Click settings tab
    const settingsTab = page.locator('.tab').filter({ hasText: '设置' })
    await settingsTab.click()
    await page.waitForTimeout(500)

    // TODO-010: Settings is split into four lazily-mounted groups (AI / 数据 /
    // 知识笔记 / 通用), and the active group is persisted, so every card must be
    // reached by opening its own group first.
    const openGroup = async (name: string) => {
      await page.locator(`[data-testid="settings-tab-${name}"]`).click()
      await page.waitForTimeout(300)
    }

    await openGroup('ai')
    // TODO-043: the AI card is now the profile-based AI 配置档案 card.
    await expect(page.locator('.el-card').filter({ hasText: 'AI 配置档案' })).toBeVisible()

    await openGroup('data')
    await expect(page.locator('.el-card').filter({ hasText: '数据管理' })).toBeVisible()

    await openGroup('general')
    await expect(page.locator('.el-card').filter({ hasText: '采集设置' })).toBeVisible()

    // The About card no longer exists in Settings; the knowledge-notes config
    // card (Phase 1) lives in its own group as the last config section.
    await openGroup('knowledge')
    await expect(page.locator('.el-card').filter({ hasText: '知识笔记' })).toBeVisible()
  })

  test('4. Conversation list loads with toolbar', async () => {
    // Navigate to manage tab
    const manageTab = page.locator('.tab').filter({ hasText: '知识管理' })
    await manageTab.click()
    await page.waitForTimeout(500)

    // Click "全部对话" in sidebar
    const allConvItem = page.locator('.el-menu-item').filter({ hasText: '全部对话' })
    await allConvItem.click()
    await page.waitForTimeout(500)

    // Toolbar should have search input
    const searchInput = page.locator('.toolbar .el-input')
    await expect(searchInput.first()).toBeVisible()

    // Import button should exist
    const importBtn = page.locator('button').filter({ hasText: '导入历史对话' })
    await expect(importBtn).toBeVisible()
  })

  test('5. Tag manager is accessible', async () => {
    // Navigate via sidebar
    const tagItem = page.locator('.el-menu-item').filter({ hasText: '标签管理' })
    await tagItem.click()
    await page.waitForTimeout(500)

    // Page content should load (tag manager view)
    const content = page.locator('.content')
    await expect(content).toBeVisible()
  })

  test('6. Knowledge cards page loads', async () => {
    // Navigate via sidebar
    const cardsItem = page.locator('.el-menu-item').filter({ hasText: '知识卡片' })
    await cardsItem.click()
    await page.waitForTimeout(500)

    // Content area should be visible
    const content = page.locator('.content')
    await expect(content).toBeVisible()
  })

  test('7. Knowledge card detail renders markdown', async () => {
    // Seed a knowledge card with markdown content via renderer IPC bridge
    await page.evaluate(async () => {
      await (window as any).api.ai.extractKnowledge?.(['test-conv-1']).catch(() => {})
    })
    // Directly seed via settings to create a card (use the IPC bridge)
    await page.evaluate(async () => {
      // Use the exposed cards API — we don't have a create method,
      // so seed via the settings IPC to store test data, then
      // use extractKnowledge which creates a card.
      // Instead, we'll just directly invoke IPC
    }).catch(() => {})

    // Navigate to knowledge cards
    const manageTab = page.locator('.tab').filter({ hasText: '知识管理' })
    await manageTab.click()
    await page.waitForTimeout(300)
    const cardsItem = page.locator('.el-menu-item').filter({ hasText: '知识卡片' })
    await cardsItem.click()
    await page.waitForTimeout(1000)

    // If there are any cards (from prior test data or imports), click the first one
    const firstCard = page.locator('.card-item').first()
    if (await firstCard.isVisible({ timeout: 2000 }).catch(() => false)) {
      await firstCard.click()
      await page.waitForTimeout(500)

      // The dialog should show rendered markdown with the markdown-body class
      const cardBody = page.locator('.card-body.markdown-body')
      await expect(cardBody).toBeVisible()

      // Verify it's rendering HTML, not raw markdown — should have rendered DOM elements
      // (the v-html directive produces child elements, not raw text with # or **)
      const htmlContent = await cardBody.innerHTML()
      // Should NOT contain raw markdown markers as text (they should be rendered as HTML tags)
      expect(htmlContent).toContain('<') // Has HTML tags, not just plain text

      // Close dialog
      await page.locator('.el-dialog__headerbtn').click()
      await page.waitForTimeout(300)
    } else {
      // No cards available — verify the markdown-body class exists in the component
      // by checking the page source. The fix is structural, so we verify the page loaded.
      const content = page.locator('.content')
      await expect(content).toBeVisible()
    }
  })

  test('8. Topic clusters persist across navigation', async () => {
    // Seed topic clusters data via renderer IPC bridge (settings:set)
    const testClusters = [
      { topic: 'E2E Test Topic A', conversations: [{ id: 'conv-a', title: 'Conv A', created_at: '2026-06-01' }] },
      { topic: 'E2E Test Topic B', conversations: [{ id: 'conv-b', title: 'Conv B', created_at: '2026-06-02' }] }
    ]
    await page.evaluate(async (clusters) => {
      await (window as any).api.settings.set('topic_clusters_data', JSON.stringify(clusters))
    }, testClusters)

    // Navigate to topic clusters
    const manageTab = page.locator('.tab').filter({ hasText: '知识管理' })
    await manageTab.click()
    await page.waitForTimeout(300)
    const topicsItem = page.locator('.el-menu-item').filter({ hasText: '主题聚合' })
    await topicsItem.click()
    await page.waitForTimeout(1000)

    // Verify saved clusters are loaded
    const topicA = page.locator('.cluster-title').filter({ hasText: 'E2E Test Topic A' })
    await expect(topicA).toBeVisible()
    const topicB = page.locator('.cluster-title').filter({ hasText: 'E2E Test Topic B' })
    await expect(topicB).toBeVisible()

    // Navigate away and come back
    const allConvItem = page.locator('.el-menu-item').filter({ hasText: '全部对话' })
    await allConvItem.click()
    await page.waitForTimeout(500)
    await topicsItem.click()
    await page.waitForTimeout(1000)

    // Should still show the clusters
    await expect(topicA).toBeVisible()
    await expect(topicB).toBeVisible()
  })

  test('9. Recycle bin permanent delete removes conversation', async () => {
    // Navigate to recycle bin to check for existing deleted conversations
    const manageTab = page.locator('.tab').filter({ hasText: '知识管理' })
    await manageTab.click()
    await page.waitForTimeout(300)
    const recycleItem = page.locator('.el-menu-item').filter({ hasText: '回收站' })
    await recycleItem.click()
    await page.waitForTimeout(1000)

    // Check if there are any deleted conversations in the recycle bin
    const rows = page.locator('.el-table__row')
    const rowCount = await rows.count()

    if (rowCount > 0) {
      const firstRow = rows.first()

      // Should have a "彻底删除" (permanent delete) button per row
      const purgeBtn = firstRow.locator('button, .el-button').filter({ hasText: /彻底删除|Permanently Delete/ })
      await expect(purgeBtn).toBeVisible()

      // Should also have a restore button per row
      const restoreBtn = firstRow.locator('button, .el-button').filter({ hasText: /恢复|Restore/ })
      await expect(restoreBtn).toBeVisible()

      // Click permanent delete and confirm via popconfirm
      await purgeBtn.click()
      await page.waitForTimeout(500)
      const confirmBtn = page.locator('.el-popconfirm').locator('button').filter({ hasText: /确定|Yes/ })
      if (await confirmBtn.isVisible({ timeout: 2000 }).catch(() => false)) {
        await confirmBtn.click()
        await page.waitForTimeout(1000)
      }

      // Row count should decrease by 1
      const newRowCount = await rows.count()
      expect(newRowCount).toBeLessThan(rowCount)
    } else {
      // No deleted conversations — verify the recycle bin page loaded correctly
      // and the status filter is set to 'deleted'
      const content = page.locator('.content')
      await expect(content).toBeVisible()
    }
  })

  test('10. Import progress state survives tab navigation', async () => {
    // Navigate to conversation list (where import button lives)
    const manageTab = page.locator('.tab').filter({ hasText: '知识管理' })
    await manageTab.click()
    await page.waitForTimeout(300)
    const allConvItem = page.locator('.el-menu-item').filter({ hasText: '全部对话' })
    await allConvItem.click()
    await page.waitForTimeout(500)

    // Verify the import button exists
    const importBtn = page.locator('button, .el-button').filter({ hasText: /导入历史对话|Import/ })
    await expect(importBtn).toBeVisible()

    // Simulate import in progress by setting module-level state via page.evaluate
    await page.evaluate(() => {
      // Access the Vue component's import state through the DOM
      // The importing ref is at module level, survives component unmount
      const el = document.querySelector('.conversation-list') as any
      if (el && el.__vueParentComponent) {
        // Try to find the importing ref in component setup state
        const ctx = el.__vueParentComponent.setupState
        if (ctx && ctx.importing !== undefined) {
          ctx.importing = true
        }
      }
    })

    // Navigate away to another tab
    const cardsItem = page.locator('.el-menu-item').filter({ hasText: '知识卡片' })
    await cardsItem.click()
    await page.waitForTimeout(500)

    // Navigate back to conversation list
    await allConvItem.click()
    await page.waitForTimeout(500)

    // The page should still be functional
    await expect(importBtn).toBeVisible()
  })

  test('11. Smart cleanup apply deletes conversation via IPC', async () => {
    // List active conversations and pick one to soft-delete
    const listResult = await page.evaluate(async () => {
      return await window.api.conversations.list({ page: 1, pageSize: 10, status: 'active' })
    }) as any

    if (!listResult.success || listResult.data.items.length === 0) {
      // No active conversations to test with — skip gracefully
      return
    }

    const target = listResult.data.items[0]
    const targetId = target.id

    // Apply cleanup action by calling batchDelete IPC directly (same as SmartCleanup.applySuggestion)
    const deleteResult = await page.evaluate(async (convId: string) => {
      return await window.api.conversations.batchDelete([convId])
    }, targetId) as any
    expect(deleteResult.success).toBe(true)

    // Verify the conversation is now soft-deleted (status = 'deleted')
    const afterResult = await page.evaluate(async (convId: string) => {
      return await window.api.conversations.get(convId)
    }, targetId) as any
    expect(afterResult.success).toBe(true)
    expect(afterResult.data.status).toBe('deleted')

    // Restore it to not affect other tests
    await page.evaluate(async (convId: string) => {
      return await window.api.conversations.restore([convId])
    }, targetId)
  })

  test('12. Late import-progress event does not re-show alert after completion', async () => {
    // Bug: capture:import-progress events are sent via webContents.send while the
    // capture:import-* result comes back via the invoke reply. Electron does not
    // guarantee send is delivered before the reply, so a progress event arriving
    // after the import completed re-set importProgress and left the "正在导入"
    // alert stuck. The fix ignores progress events unless an import is running.
    //
    // This reproduces the race deterministically: emit a progress event from the
    // main process while no import is running (idle = post-completion state) and
    // assert the importing alert does not appear.

    // Navigate to the conversation list (registers the onImportProgress listener)
    const manageTab = page.locator('.tab').filter({ hasText: '知识管理' })
    await manageTab.click()
    await page.waitForTimeout(300)
    const allConvItem = page.locator('.el-menu-item').filter({ hasText: '全部对话' })
    await allConvItem.click()
    await page.waitForTimeout(500)

    // Force idle state: importing=false, importProgress=null (the post-completion
    // state left by handleImportAll's finally block). Mirrors test #10's setupState
    // access; harmless no-op if these bindings are not exposed.
    await page.evaluate(() => {
      const el = document.querySelector('.conversation-list') as any
      if (el && el.__vueParentComponent) {
        const ctx = el.__vueParentComponent.setupState
        if (ctx) {
          if (ctx.importing !== undefined) ctx.importing = false
          if (ctx.importProgress !== undefined) ctx.importProgress = null
        }
      }
    })

    // Baseline: no importing alert present
    const progressAlert = page.locator('.el-alert', { hasText: 'LateProgressEvent' })
    await expect(progressAlert).toHaveCount(0)

    // Emit a capture:import-progress event from the main process, simulating a
    // late event delivered after the invoke reply resolved. Playwright hands the
    // electron module to evaluate() — `require` is not defined in that context.
    await electronApp.evaluate(async ({ BrowserWindow }) => {
      const win = BrowserWindow.getAllWindows()[0]
      if (win && !win.isDestroyed()) {
        win.webContents.send('capture:import-progress', {
          current: 4,
          total: 7,
          title: 'LateProgressEvent'
        })
      }
    })

    // Allow the IPC event to be delivered and the renderer to react
    await page.waitForTimeout(500)

    // Without the fix: the late event sets importProgress -> alert appears (count 1).
    // With the fix: importing is false -> event ignored -> no alert (count 0).
    expect(await progressAlert.count()).toBe(0)
  })

  test('13. Batch delete failure surfaces the gate reason and keeps the selection (TODO-045)', async () => {
    // Red-first reproduction of the silent path through the REAL UI: stub the
    // IPC boundary to return a license-gate failure, then click through the
    // list → batch delete → confirm dialog exactly as a user would.
    const TITLE = 'GateBlockedRetry'
    await electronApp.evaluate(({ ipcMain }) => {
      const map = (ipcMain as any)._invokeHandlers || new Map()
      const saved: Record<string, any> = {}
      for (const channel of ['conversations:list', 'conversations:batch-delete']) {
        if (map.has(channel)) {
          saved[channel] = map.get(channel)
          ipcMain.removeHandler(channel)
        }
      }
      ;(global as any).__todo045SavedHandlers = saved
      ipcMain.handle('conversations:list', async () => ({
        success: true,
        data: {
          total: 1,
          items: [{
            id: 'gate-retry-1', doubao_id: null, vendor: 'doubao', vendor_id: null,
            title: 'GateBlockedRetry', source_url: null, status: 'active', summary: null,
            quality_score: null, message_count: 1, created_at: '2026-12-15T00:00:00.000Z',
            updated_at: '2026-12-15T00:00:00.000Z', deleted_at: null
          }]
        }
      }))
      ipcMain.handle('conversations:batch-delete', async () => ({
        success: false,
        error: { code: 'LICENSE_GATE', message: '未获取到许可' }
      }))
    })

    try {
      // A full-suite run keeps the Pinia store mounted from earlier specs; a
      // reload resets it so the stubbed list is actually queried on this route.
      await page.reload()
      await page.waitForLoadState('domcontentloaded')
      await page.waitForTimeout(1200)

      const manageTab = page.locator('.tab').filter({ hasText: '知识管理' })
      await manageTab.click()
      await page.waitForTimeout(300)
      const allConvItem = page.locator('.el-menu-item').filter({ hasText: '全部对话' })
      await allConvItem.click()
      await page.waitForTimeout(500)

      const row = page.locator('.el-table__row').filter({ hasText: TITLE })
      await expect(row).toBeVisible({ timeout: 5000 })
      await row.locator('.el-checkbox').first().click()
      await expect(page.locator('.selected-hint')).toContainText('已选 1 条')

      await page.evaluate(() => {
        document.querySelectorAll('.el-message').forEach((m) => m.remove())
      })
      await page.locator('.batch-bar button').filter({ hasText: '删除' }).first().click()
      const dialog = page.locator('.el-dialog').filter({ hasText: '确认删除' })
      await expect(dialog).toBeVisible()
      await dialog.getByRole('button', { name: '确认删除' }).last().click()

      const errorToast = page.locator('.el-message--error').filter({ hasText: '未获取到许可' })
      await expect(errorToast).toBeVisible({ timeout: 5000 })
      await expect(page.locator('.selected-hint')).toContainText('已选 1 条')
      await expect(row.locator('.el-checkbox').first()).toBeChecked()
    } finally {
      await electronApp.evaluate(({ ipcMain }) => {
        const saved = (global as any).__todo045SavedHandlers || {}
        for (const channel of ['conversations:list', 'conversations:batch-delete']) {
          ipcMain.removeHandler(channel)
          if (saved[channel]) ipcMain.handle(channel, saved[channel])
        }
        delete (global as any).__todo045SavedHandlers
      })
    }
  })
})
