import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'

let electronApp: ElectronApplication
let page: Page
let previousVendor: string | null = null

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
  const current = await page.evaluate(async () => {
    return await (window as any).api.settings.get('active_vendor')
  })
  previousVendor = current.success ? current.data : null
})

test.afterAll(async () => {
  if (page && previousVendor) {
    try {
      await page.evaluate(async (vendor) => {
        await (window as any).api.settings.set('active_vendor', vendor)
      }, previousVendor)
    } catch {
      // best-effort restore of the shared E2E profile
    }
  }
  if (electronApp) await electronApp.close()
})

test('startup follows the persisted non-default vendor', async () => {
  const saved = await page.evaluate(async () => {
    return await (window as any).api.settings.set('active_vendor', 'yuanbao')
  })
  expect(saved.success).toBe(true)

  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
  expect(await page.evaluate(() => window.location.hash)).toBe('#/vendor/yuanbao')
})
