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
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
    }
  })
  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  // Navigate while the asynchronous startup vendor.switch is still pending.
  // The startup path must not overwrite this route.
  await page.evaluate(() => {
    window.location.hash = '#/about'
  })
})

test.afterAll(async () => {
  if (electronApp) await electronApp.close()
})

test('startup vendor switch does not override navigation chosen before boot', async () => {
  await expect(page.locator('.about-page')).toBeVisible({ timeout: 15000 })
  await page.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
  expect(await page.evaluate(() => window.location.hash)).toBe('#/about')
  await expect(page.locator('.about-page')).toBeVisible()
})
