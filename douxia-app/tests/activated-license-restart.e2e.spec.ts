/**
 * TODO-025 E2E: an activated license survives a restart.
 *
 * The recorded incident cache is seeded verbatim: `status: active`, written at
 * 05:19:38.531Z, with `official_expires_at` only 115 ms later. Reading it with
 * the wall clock (now later than that timestamp) resolved to `expired` and
 * locked the feature gate; in the incident that misjudgement also let the
 * startup trial check replace the paid cache.
 *
 * Determinism / isolation:
 *  - a wrapper main script redirects `app.getPath('userData')` to a scratch
 *    dir BEFORE the app's own `app.setPath` runs (the packaged entry point
 *    hard-codes `<appData>/douxia`, so a post-launch redirect is too late);
 *  - `LIANXIA_DEFAULTS_PATH` points at an identity-less defaults file, so no
 *    SDK identity is configured and both launches stay offline; the seeded
 *    cache is the only license state they read.
 *
 * Run: npm run test:e2e
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const MAIN = join(__dirname, '../out/main/index.js')

/** The incident cache, byte-for-byte (see TODO-025). */
const INCIDENT = JSON.stringify({
  result: {
    license_id: 'bee4572c-800b-4b3c-9480-771af6a17fa2',
    status: 'active',
    official_expires_at: '2026-11-05T05:19:38.646308747Z',
    offline_grace: false,
  },
  verified: true,
  checked_at: '2026-11-05T05:19:38.531Z',
})

let rootDir: string
let userDataDir: string
let wrapperPath: string
let defaultsPath: string
let electronApp: ElectronApplication
let page: Page

/** Redirect `userData` before the app's own `app.setPath` can force `<appData>/douxia`. */
function writeWrapper(dir: string): string {
  const path = join(dir, 'e2e-main.cjs')
  writeFileSync(
    path,
    `const { app } = require('electron')
const forced = process.env.DOUXIA_E2E_USER_DATA
const realGetPath = app.getPath.bind(app)
const realSetPath = app.setPath.bind(app)
app.getPath = (name) => (name === 'userData' && forced ? forced : realGetPath(name))
app.setPath = (name, value) => { if (name !== 'userData') realSetPath(name, value) }
require(process.env.DOUXIA_E2E_MAIN)
`,
    'utf-8',
  )
  return path
}

async function launch(): Promise<{ app: ElectronApplication; page: Page }> {
  const app = await electron.launch({
    args: ['--no-sandbox', wrapperPath],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      DOUXIA_E2E_USER_DATA: userDataDir,
      DOUXIA_E2E_MAIN: MAIN,
      LIANXIA_DEFAULTS_PATH: defaultsPath,
    },
  })
  const win = await app.firstWindow()
  await win.waitForLoadState('domcontentloaded')
  await win.waitForFunction(() => !!(window as any).api?.settings)
  return { app, page: win }
}

async function readLicense(target: Page): Promise<{ status: string; allowed: boolean; reason: string }> {
  const result = await target.evaluate(() => (window as any).api.lianxia.licenseStatus())
  expect(result.success).toBe(true)
  return result.data
}

async function openAccount(target: Page): Promise<void> {
  await target.evaluate(() => {
    window.location.hash = '#/account'
  })
  await target.waitForSelector('[data-testid="account-status-grid"]', { timeout: 15000 })
}

/** The gate is open and the UI reads as an activated license, not trial/expired. */
async function expectActivated(target: Page): Promise<void> {
  const license = await readLicense(target)
  expect(license.status).toBe('active')
  expect(license.allowed).toBe(true)

  const row = target.locator('[data-testid="account-status-value-license"]')
  await expect(row).toHaveText(/正式许可/)
  await expect(row).not.toHaveText(/已过期/)
  await expect(row).not.toHaveText(/试用中/)
}

test.beforeAll(async () => {
  rootDir = mkdtempSync(join(tmpdir(), 'douxia-activated-license-e2e-'))
  userDataDir = join(rootDir, 'userdata')
  mkdirSync(userDataDir, { recursive: true })
  wrapperPath = writeWrapper(rootDir)
  defaultsPath = join(rootDir, 'lianxia.defaults.json')
  writeFileSync(defaultsPath, JSON.stringify({ appSlug: 'douxia', enabled: false }), 'utf-8')
  const launched = await launch()
  electronApp = launched.app
  page = launched.page
})

test.afterAll(async () => {
  if (electronApp) {
    try {
      await electronApp.close()
    } catch {
      /* already closed by the restart test */
    }
  }
  if (rootDir) rmSync(rootDir, { recursive: true, force: true })
})

test('the seeded activated license stays allowed after a reload', async () => {
  test.setTimeout(120000)

  // Fresh scratch DB: nothing cached yet.
  expect((await readLicense(page)).status).toBe('none')

  await page.evaluate(async (license) => {
    await (window as any).api.settings.set('lianxia_license', license)
  }, INCIDENT)
  await page.reload()
  await page.waitForFunction(() => !!(window as any).api?.settings)

  await openAccount(page)
  await expectActivated(page)
})

test('the same activation is still allowed after a full restart', async () => {
  test.setTimeout(180000)

  // The first launch already read the cache with the wall clock; the bug showed
  // up on the next launch, when the refresh replaced it. Close and relaunch,
  // keeping the same scratch userData and the same seeded cache.
  await electronApp.close()
  const relaunched = await launch()
  electronApp = relaunched.app
  page = relaunched.page

  await openAccount(page)
  await expectActivated(page)
})
