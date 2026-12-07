/**
 * TODO-018 E2E: the About page shows the real app version next to the git
 * commit the running build was made from.
 *
 * Runs in the real built app: the version must be the package.json version and
 * the commit row the first 7 chars of the checkout's HEAD at build time —
 * cross-checked here against `git rev-parse HEAD`, which is exactly what the
 * vite config baked into the bundle when `npm run test:e2e` built the app.
 * A build without git metadata hides the commit row instead of breaking the
 * page; that degradation is pinned by tests/about-version.test.ts.
 *
 * Run: npm run test:e2e
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { execSync } from 'child_process'
import { readFileSync } from 'fs'
import { join } from 'path'

const APP_ROOT = join(__dirname, '..')
const pkgVersion = JSON.parse(readFileSync(join(APP_ROOT, 'package.json'), 'utf-8')).version
const headShort = execSync('git rev-parse HEAD', { cwd: APP_ROOT, encoding: 'utf-8' })
  .trim()
  .slice(0, 7)

let electronApp: ElectronApplication
let page: Page

/**
 * Pick the application window. On a warm profile the app lazily attaches a
 * BrowserView for the last-used vendor during boot, and Playwright can surface
 * that view as a window before the main one (it loads the live vendor site and
 * has no `window.api` bridge). Wait for the window that carries the bridge.
 */
async function mainWindow(app: ElectronApplication): Promise<Page> {
  const deadline = Date.now() + 30000
  while (Date.now() < deadline) {
    for (const candidate of app.windows()) {
      if (candidate.isClosed()) continue
      const hasBridge = await candidate
        .evaluate(() => !!(window as any).api?.app)
        .catch(() => false)
      if (hasBridge) return candidate
    }
    await new Promise((resolve) => setTimeout(resolve, 250))
  }
  throw new Error('main window with the window.api bridge did not appear within 30s')
}

test.beforeAll(async () => {
  // Launch through the app root (as the dev loop and the packaged app do) so
  // Electron resolves package.json's main + version. Passing out/main/index.js
  // directly would make Electron treat out/ as the app path, and
  // app.getVersion() would fall back to Electron's own version.
  electronApp = await electron.launch({
    args: ['--no-sandbox', '.'],
    cwd: APP_ROOT,
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true'
    }
  })
  page = await mainWindow(electronApp)
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
  await page.evaluate(() => {
    window.location.hash = '#/about'
  })
  await expect(page.locator('.about-page')).toBeVisible({ timeout: 15000 })
})

test.afterAll(async () => {
  if (electronApp) {
    await electronApp.close()
  }
})

test('shows the real version and the build commit (first 7 chars)', async () => {
  // Hero and descriptions card both show the package.json version.
  await expect(page.locator('.about-version')).toHaveText(`v${pkgVersion}`)
  const descriptions = page.locator('.about-page .el-descriptions')
  await expect(descriptions).toContainText(pkgVersion)

  // The commit row shows exactly the first 7 chars of the build-time HEAD SHA...
  const commitCell = page.locator('.about-page .el-descriptions td', { hasText: headShort })
  await expect(commitCell).toHaveText(headShort)
  // ...and only the short hash — not the full 40-char SHA.
  const headFull = execSync('git rev-parse HEAD', { cwd: APP_ROOT, encoding: 'utf-8' }).trim()
  await expect(descriptions).not.toContainText(headFull)
})
