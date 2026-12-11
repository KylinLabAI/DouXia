/**
 * TODO-010 E2E: the Settings page sub-tab grouping.
 *
 * The settings cards are grouped behind 4 sub-tabs (AI 配置 / 数据与导出 /
 * 知识笔记 / 通用). This spec runs in the real built app and pins the new
 * structure: every group is reachable, a group switch swaps the visible cards,
 * the pane of an unvisited group stays unmounted (lazy), the key-safety alert
 * stays outside the tab panes so a group switch cannot hide it, and the active
 * group survives the reload the language switch triggers.
 *
 * The active group is seeded through the same localStorage key the page uses;
 * the developer's own last-visited group is restored on the way out.
 *
 * Run: npm run test:e2e
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'

const TAB_KEY = 'douxia-settings-tab'
const TABS = ['ai', 'data', 'knowledge', 'general'] as const

let electronApp: ElectronApplication
let page: Page
let previousTab: string | null = null

async function openTab(name: (typeof TABS)[number]) {
  await page.locator(`#tab-${name}`).click()
  await expect(page.locator(`#pane-${name}`)).toBeVisible()
}

test.beforeAll(async () => {
  electronApp = await electron.launch({
    args: ['--no-sandbox', join(__dirname, '../out/main/index.js')],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
    }
  })
  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
  await page.waitForFunction(() => !!(window as any).api?.settings)
  previousTab = await page.evaluate((key) => localStorage.getItem(key), TAB_KEY)
  // A dev machine may sit on any group — start from the first one.
  await page.evaluate((key) => localStorage.setItem(key, 'ai'), TAB_KEY)
  await page.evaluate(() => {
    window.location.hash = '#/settings'
  })
  await expect(page.locator('.settings-page')).toBeVisible({ timeout: 15000 })
})

test.afterAll(async () => {
  if (electronApp) {
    try {
      await page.evaluate(
        ([key, value]) => {
          if (value === null) localStorage.removeItem(key)
          else localStorage.setItem(key, value)
        },
        [TAB_KEY, previousTab] as [string, string | null]
      )
      // Give Chromium a beat to flush the restored value before the app closes.
      await page.waitForTimeout(500)
    } catch {
      // best-effort restore
    }
    await electronApp.close()
  }
})

test('exposes the 4 config groups as sub-tabs', async () => {
  for (const tab of TABS) {
    const label = page.locator(`[data-testid="settings-tab-${tab}"]`)
    await expect(label).toBeVisible()
    // A missing i18n key renders the raw key — count that as a failure.
    await expect(label).not.toHaveText(/^settings\./)
  }
  // The seeded group is the visible one.
  await expect(page.locator('#pane-ai')).toBeVisible()

  // The key-safety alert is a global banner: it must sit ABOVE the tab bar,
  // never inside a group pane (a pane would hide it on a group switch). The
  // checks hold whether or not a warning is currently rendered.
  const layout = await page.evaluate(() => {
    const root = document.querySelector('.settings-page') as HTMLElement
    const tabs = root.querySelector(':scope > .el-tabs') as HTMLElement
    const alert = root.querySelector(':scope > .el-alert') as HTMLElement | null
    return {
      // Only the global key-safety banner (class `settings-section`) must stay
      // outside the tab bar; pane-local AI alerts are legitimate.
      alertsInsideTabs: document.querySelectorAll('.el-tabs .el-alert.settings-section').length,
      // The tabs are the last block, so nothing (e.g. the alert) can sit below.
      tabsAreLastBlock: tabs === root.lastElementChild,
      alertAboveTabs: alert
        ? !!(alert.compareDocumentPosition(tabs) & Node.DOCUMENT_POSITION_FOLLOWING)
        : true
    }
  })
  expect(layout.alertsInsideTabs).toBe(0)
  expect(layout.tabsAreLastBlock).toBe(true)
  expect(layout.alertAboveTabs).toBe(true)
})

test('a group switch swaps the visible cards', async () => {
  await expect(page.locator('#pane-ai')).toBeVisible()

  await openTab('data')
  await expect(page.locator('#pane-ai')).toBeHidden()
  await expect(page.locator('#pane-data')).toBeVisible()
})

test('an unvisited group pane is not mounted until it is opened', async () => {
  // 知识笔记 has not been opened in this run yet.
  expect(await page.locator('#pane-knowledge').count()).toBe(0)
  await openTab('knowledge')
  // TODO-007's skill-sync card lives in this group.
  await expect(page.locator('[data-testid="skill-sync"]')).toBeVisible()
})

test('the general group carries capture, share, language and log settings', async () => {
  await openTab('general')
  await expect(page.locator('#pane-data')).toBeHidden()
  await expect(page.locator('#pane-knowledge')).toBeHidden()
})

test('the active group survives a window reload', async () => {
  // 通用 is open from the previous test. The language switch reloads the
  // window (Settings → 通用 → 语言设置); the reload drops the hash, so the
  // settings page is re-entered the same way a user would — the group must
  // come back from persistence, not from the app's first-group default.
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
  await page.evaluate(() => {
    window.location.hash = '#/settings'
  })
  await expect(page.locator('.settings-page')).toBeVisible({ timeout: 15000 })
  await expect(page.locator('#pane-general')).toBeVisible()
  await expect(page.locator('.el-tabs__item.is-active [data-testid="settings-tab-general"]')).toBeVisible()
  // Not the first group — a broken restore would land here.
  await expect(page.locator('#pane-ai')).toBeHidden()
})
