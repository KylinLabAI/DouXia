/**
 * TODO-024 / TODO-026 E2E: the Account tab is a readable status summary whose
 * action entries follow the sign-in and license state (never `registered`,
 * never "did the user type a code").
 *
 * Runs the real built app. Two things are injected so the test is
 * deterministic and never touches the developer's own app data:
 *
 *  1. a wrapper main script redirects `app.getPath('userData')` to a scratch
 *     dir BEFORE the app's own `app.setPath` runs (the packaged entry point
 *     hard-codes `<appData>/douxia`, so a post-launch redirect would be too
 *     late for the database);
 *  2. `LIANXIA_DEFAULTS_PATH` points at an identity-less defaults file, which
 *     keeps the LianXia integration inert (no SDK / keychain / network), so
 *     the card renders exactly what the seeded settings say.
 *
 * Only the app's own data dir is redirected (app-level paths need it); Electron's
 * native Chromium profile and `~/Library/Logs/douxia` still use the real paths,
 * exactly like the other e2e specs. The SQLite DB under test never is the dev's.
 *
 * The restart assertion reuses the same scratch userData, which is what makes
 * it a real "next launch" rather than a reload.
 *
 * Run: npm run test:e2e
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const MAIN = join(__dirname, '../out/main/index.js')
const ACCOUNT_ID = '2c223198-55bd-465e-a499-3c2ddd30a77b'
const EMAIL = '12789828@qq.com'
const NICKNAME = 'kylinlab'

const SEED_PROFILE = JSON.stringify({ user_id: ACCOUNT_ID, nickname: NICKNAME, email: EMAIL })
const SEED_ANON = JSON.stringify({ user_id: ACCOUNT_ID })
// A verified, definitely-still-current formal license (no expiry judgement is
// exercised here — the row mirrors the view; TODO-025 owns the expiry fix).
const SEED_LICENSE = JSON.stringify({
  // Noon UTC so the local-day rendering is 2027-03-01 in every realistic zone.
  result: { status: 'active', official_expires_at: '2027-03-01T12:00:00.000Z', offline_grace: false },
  verified: true,
  checked_at: '2026-11-05T00:00:00.000Z',
})
const SEED_TRIAL = JSON.stringify({
  result: { status: 'trial', trial_expires_at: '2026-12-31T12:00:00.000Z', offline_grace: false },
  verified: true,
  checked_at: '2026-11-05T00:00:00.000Z',
})

let rootDir: string
let userDataDir: string
let wrapperPath: string
let defaultsPath: string
let electronApp: ElectronApplication
let page: Page

/**
 * The packaged entry point forces `userData` to `<appData>/douxia`; wrap it so
 * the database and every `app.getPath('userData')` caller use the scratch dir.
 */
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
  await win.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
  return { app, page: win }
}

async function seedSettings(target: Page): Promise<void> {
  await target.evaluate(
    async (seed) => {
      const api = (window as any).api
      await api.settings.set('lianxia_user_profile', seed.profile)
      await api.settings.set('lianxia_anonymous_user', seed.anon)
      await api.settings.set('lianxia_license', seed.license)
    },
    { profile: SEED_PROFILE, anon: SEED_ANON, license: SEED_LICENSE },
  )
}

async function openAccount(target: Page): Promise<void> {
  await target.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
  await target.evaluate(() => {
    window.location.hash = '#/account'
  })
  await target.waitForSelector('[data-testid="account-status-grid"]', { timeout: 15000 })
}

/** Auto-retrying assertion on one status value (the async views load separately). */
function value(target: Page, key: string) {
  return target.locator(`[data-testid="account-status-value-${key}"]`)
}

/** The signed-in facts the summary must show. */
async function expectSignedInRows(target: Page): Promise<void> {
  await expect(target.locator('[data-testid^="account-status-label-"]')).toHaveText([
    '授权服务',
    '许可',
    '设备',
    '账号',
    '登录状态',
    '名称',
    '邮箱',
  ])
  await expect(value(target, 'account')).toHaveText('正式账号')
  await expect(value(target, 'sign-in')).toHaveText(`已登录（${NICKNAME}）`)
  await expect(value(target, 'name')).toHaveText(NICKNAME)
  await expect(value(target, 'email')).toHaveText(EMAIL)
  await expect(value(target, 'license')).toHaveText('正式许可 · 有效期至 2027-03-01')
  // Inert integration ⇒ the probe reports "unknown", never a fake green.
  await expect(value(target, 'authorization-service')).toHaveText('状态未知')
}

/** The account id must not survive anywhere, not just outside the grid. */
async function expectNoAccountId(target: Page): Promise<void> {
  await expect(target.locator('[data-testid="account-id"]')).toHaveCount(0)
  expect(await target.locator('body').innerText()).not.toContain(ACCOUNT_ID)
}

/** The action entries the identity / license state allows. */
async function expectActionGates(target: Page, signedIn: boolean): Promise<void> {
  if (signedIn) {
    await expect(target.locator('[data-testid="account-upgrade-row"]')).toHaveCount(0)
    await expect(target.getByText('第三方登录', { exact: true })).toHaveCount(0)
    await expect(target.locator('[data-testid="account-signout-row"]')).toHaveCount(1)
  } else {
    await expect(target.locator('[data-testid="account-signout-row"]')).toHaveCount(0)
    const upgradeRow = target.locator('[data-testid="account-upgrade-row"]')
    await expect(upgradeRow).toHaveCount(1)
    await expect(upgradeRow.getByRole('button')).toHaveText(['创建新账号升级', '登录已有账号'])
  }
  // A device-bound full license stays in maintenance mode regardless of identity:
  // no activation input, no redeem button, but refresh remains available.
  await expect(target.locator('[data-testid="license-management"]')).toHaveCount(1)
  await expect(target.locator('[data-testid="license-management"]')).toContainText('许可维护')
  await expect(target.locator('[data-testid="license-management"]')).toContainText(
    '正式许可已生效，无需再次兑换。',
  )
  await expect(target.locator('[data-testid="license-activate-input"]')).toHaveCount(0)
  await expect(target.locator('[data-testid="license-redeem"]')).toHaveCount(0)
  await expect(target.locator('[data-testid="license-refresh"]')).toHaveCount(1)
}

test.beforeAll(async () => {
  rootDir = mkdtempSync(join(tmpdir(), 'douxia-account-status-e2e-'))
  userDataDir = join(rootDir, 'userdata')
  mkdirSync(userDataDir, { recursive: true })
  wrapperPath = writeWrapper(rootDir)
  defaultsPath = join(rootDir, 'lianxia.defaults.json')
  writeFileSync(defaultsPath, JSON.stringify({ appSlug: 'douxia', enabled: false }), 'utf-8')
  const launched = await launch()
  electronApp = launched.app
  page = launched.page
  await seedSettings(page)
  await page.reload()
  await page.waitForFunction(() => !!(window as any).api?.settings)
  await openAccount(page)
})

test.afterAll(async () => {
  if (electronApp) {
    try {
      await electronApp.close()
    } catch {
      /* already closed by the restart test */
    }
  }
  // The scratch userData is the only settings store this test ever wrote to,
  // so deleting it IS the restore step (the developer's own DB was never opened).
  if (rootDir) rmSync(rootDir, { recursive: true, force: true })
})

test('the status grid shows seven labelled facts and no account identifier', async () => {
  test.setTimeout(120000)
  await expectSignedInRows(page)

  const grid = await page.locator('[data-testid="account-status-grid"]').innerText()
  expect(grid).not.toMatch(/[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}/i)
  expect(grid).not.toContain('恋匣')
  expect(grid).not.toContain('验签')

  // No account-id line and no bare UUID anywhere in the tab.
  await expectNoAccountId(page)
  await expectActionGates(page, true)
})

test('logout hides the identity rows; signing in again restores them', async () => {
  test.setTimeout(120000)

  await page.getByRole('button', { name: '退出登录' }).click()
  await openAccount(page)

  await expect(page.locator('[data-testid^="account-status-label-"]')).toHaveText([
    '授权服务',
    '许可',
    '设备',
    '账号',
    '登录状态',
  ])
  await expect(value(page, 'account')).toHaveText('试用账号')
  await expect(value(page, 'sign-in')).toHaveText('未登录')
  await expectNoAccountId(page)
  // Signed out ⇒ the two upgrade entries, no sign-out row; the device-bound
  // license stays in maintenance mode (signing out must not re-open activation).
  await expectActionGates(page, false)

  // A successful sign-in persists the same non-secret profile cache; replay
  // exactly that write (no network/credentials in a GUI test) and reload.
  await page.evaluate(async (profile) => {
    await (window as any).api.settings.set('lianxia_user_profile', profile)
  }, SEED_PROFILE)
  await page.reload()
  await page.waitForFunction(() => !!(window as any).api?.settings)
  await openAccount(page)
  await expectSignedInRows(page)
  await expectNoAccountId(page)
  await expectActionGates(page, true)
})

test('a restart with the same userData keeps all seven rows', async () => {
  test.setTimeout(180000)

  await electronApp.close()
  const relaunched = await launch()
  electronApp = relaunched.app
  page = relaunched.page
  // The settings survive in the scratch SQLite DB — no re-seeding here.
  await openAccount(page)
  await expectSignedInRows(page)
  await expectNoAccountId(page)
  await expectActionGates(page, true)
})

test('a trial license re-opens the activation entry without losing the card', async () => {
  test.setTimeout(120000)

  await page.evaluate(async (license) => {
    await (window as any).api.settings.set('lianxia_license', license)
  }, SEED_TRIAL)
  await page.reload()
  await page.waitForFunction(() => !!(window as any).api?.settings)
  await openAccount(page)

  await expect(page.locator('[data-testid="license-management"]')).toHaveCount(1)
  await expect(page.locator('[data-testid="license-management"]')).toContainText('激活码')
  await expect(page.locator('[data-testid="license-management"]')).toContainText(
    '离线时仍可继续使用已验证的许可；许可过期或被吊销后，采集等功能会受限。',
  )
  await expect(page.locator('[data-testid="license-activate-input"]')).toHaveCount(1)
  await expect(page.locator('[data-testid="license-redeem"]')).toHaveCount(1)
  await expect(page.locator('[data-testid="license-refresh"]')).toHaveCount(1)

  // Restore the formal seed so the shared fixture is left as it was.
  await page.evaluate(async (license) => {
    await (window as any).api.settings.set('lianxia_license', license)
  }, SEED_LICENSE)
  await page.reload()
  await page.waitForFunction(() => !!(window as any).api?.settings)
  await openAccount(page)
  await expectActionGates(page, true)
})

test('the two upgrade entries stay mutually exclusive with the form', async () => {
  test.setTimeout(120000)

  // Start signed in (the shared fixture), then sign out to expose the entries.
  await page.getByRole('button', { name: '退出登录' }).click()
  await expect(page.locator('[data-testid="account-signout-row"]')).toHaveCount(0)

  const row = page.locator('[data-testid="account-upgrade-row"]')
  await expect(row).toHaveCount(1)
  await page.locator('[data-testid="account-upgrade-create"]').click()

  await expect(row).toHaveCount(0)
  await expect(page.locator('[data-testid="account-upgrade-create"]')).toHaveCount(0)
  await expect(page.locator('[data-testid="account-upgrade-login"]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '确认升级' })).toHaveCount(1)
  // No third synonymous entry button survives inside the opened form.
  await expect(page.getByRole('button', { name: '登录已有账号', exact: true })).toHaveCount(0)

  await page.getByRole('button', { name: '取消', exact: true }).click()
  await expect(row).toHaveCount(1)
  await expect(page.locator('[data-testid="account-upgrade-create"]')).toHaveCount(1)
  await expect(page.locator('[data-testid="account-upgrade-login"]')).toHaveCount(1)

  // The login entry opens the login-shaped form, whose submit is 确认登录.
  await page.locator('[data-testid="account-upgrade-login"]').click()
  await expect(page.locator('[data-testid="account-upgrade-row"]')).toHaveCount(0)
  await expect(page.getByRole('button', { name: '确认登录' })).toHaveCount(1)
  await expect(page.getByRole('button', { name: '确认升级' })).toHaveCount(0)
  await expect(page.getByRole('button', { name: '登录已有账号', exact: true })).toHaveCount(0)
  await page.getByRole('button', { name: '取消', exact: true }).click()
  await expect(page.locator('[data-testid="account-upgrade-row"]')).toHaveCount(1)

  // Restore the signed-in fixture for any later run.
  await page.evaluate(async (profile) => {
    await (window as any).api.settings.set('lianxia_user_profile', profile)
  }, SEED_PROFILE)
  await page.reload()
  await page.waitForFunction(() => !!(window as any).api?.settings)
  await openAccount(page)
  await expectSignedInRows(page)
})
