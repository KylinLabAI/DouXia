/**
 * TODO-043 E2E: AI profile configuration through the real app.
 *
 * Drives the real built app against a scratch userData dir (fresh settings DB)
 * and a stand-in `zhixia` binary (never a real model/CLI — guide rule). Covers
 * the user journey: first load seeds a profile from the legacy single-provider
 * setup (fresh DB → no stored key → keyless seed), the agent picker is populated
 * by ZhiXia discovery, a new external model-only profile can be created, the
 * active profile can be switched, and the connection test returns a real
 * one-turn probe verdict.
 *
 * Run: npm run test:e2e
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { chmodSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

const TAB_KEY = 'douxia-settings-tab'

let electronApp: ElectronApplication
let page: Page
let scratchDir: string
let fakeDir: string
let previousTab: string | null = null

// Stand-in zhixia binary: records argv/stdin/relevant env; FAKE_MODE steers
// per-call behavior. The app resolves it through the strict DOUXIA_ZHIXIA_CLI
// override — production hosts resolve zhixia by name on PATH instead.
function writeStandinBinary(dir: string): string {
  const bin = join(dir, 'zhixia-standin.mjs')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { readFileSync, appendFileSync } from 'fs'
const args = process.argv.slice(2)
let input = ''
try { input = readFileSync(0, 'utf8') } catch { input = '' }
const rf = process.env.FAKE_RECORD_FILE
if (rf) appendFileSync(rf, JSON.stringify({ argv: args, stdin: input }) + '\\n')
const mode = process.env.FAKE_MODE || 'ok'
if (args.includes('--list-tools')) {
  if (mode === 'fail') process.exit(1)
  console.log(JSON.stringify([
    { tool: 'zhixia', available: true, compatible: true, version: 'e2e', reason: '' },
    { tool: 'claude', available: true, compatible: true, version: 'e2e', reason: '' }
  ]))
  process.exit(0)
}
if (args.includes('--secret-set')) process.exit(mode === 'secretfail' ? 1 : 0)
if (args.includes('--prompt-stdin')) {
  if (mode === 'timeout') process.exit(124)
  if (mode === 'fatal') process.exit(1)
  console.log(JSON.stringify({ schema_version: 1, type: 'run_start', run_id: 'r' }))
  console.log(JSON.stringify({ schema_version: 1, type: 'assistant_delta', text: 'ok' }))
  console.log(JSON.stringify({ schema_version: 1, type: 'result', status: 'ok', turns: 1 }))
  process.exit(0)
}
process.exit(0)
`,
    'utf8'
  )
  chmodSync(bin, 0o755)
  return bin
}

test.beforeAll(async () => {
  if (process.platform === 'win32') test.skip(true, 'POSIX stand-in script')
  fakeDir = mkdtempSync(join(tmpdir(), 'douxia-e2e-zhixia-'))
  scratchDir = mkdtempSync(join(tmpdir(), 'douxia-e2e-profiles-'))
  const fakeBin = writeStandinBinary(fakeDir)
  electronApp = await electron.launch({
    args: ['--no-sandbox', join(__dirname, '../out/main/index.js')],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      DOUXIA_E2E: '1',
      // Fresh settings DB per run: the profile migration must be observable.
      DOUXIA_E2E_USER_DATA: scratchDir,
      // Strict stand-in override — never a real zhixia, never a real model.
      DOUXIA_ZHIXIA_CLI: fakeBin,
      FAKE_MODE: 'ok',
      FAKE_RECORD_FILE: join(fakeDir, 'record.json')
    }
  })
  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
  await page.waitForFunction(() => !!(window as any).api?.settings)
  previousTab = await page.evaluate((key) => localStorage.getItem(key), TAB_KEY)
  await page.evaluate((key) => localStorage.setItem(key, 'ai'), TAB_KEY)
  await page.evaluate(() => {
    window.location.hash = '#/settings'
  })
  await expect(page.locator('.settings-page')).toBeVisible({ timeout: 15000 })
  await expect(page.locator('#pane-ai')).toBeVisible({ timeout: 15000 })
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
      await page.waitForTimeout(500)
    } catch {
      // best-effort restore
    }
    await electronApp.close()
  }
  try {
    rmSync(scratchDir, { recursive: true, force: true })
    rmSync(fakeDir, { recursive: true, force: true })
  } catch {
    // best-effort cleanup
  }
})

test('first load seeds one profile from the legacy setup (fresh DB → keyless)', async () => {
  // The fresh settings DB has no legacy credentials, so the migration seeds
  // the default profile without staging a key.
  await expect(page.locator('#ai-profile-select')).toBeVisible()
  await page.locator('#ai-profile-select').click()
  await expect(page.getByRole('option', { name: /默认/ })).toBeVisible()
  await page.keyboard.press('Escape')
})

test('the agent picker is populated by ZhiXia discovery (never an empty list)', async () => {
  await expect(page.locator('#ai-agent-select')).toBeVisible()
  // Discovery succeeded through the stand-in: built-in + external agents listed.
  await page.locator('#ai-agent-select').click()
  await expect(page.getByRole('option', { name: 'zhixia' })).toBeVisible()
  await expect(page.getByRole('option', { name: 'claude' })).toBeVisible()
  await page.keyboard.press('Escape')
})

test('an external model-only profile can be created, saved and switched to', async () => {
  await page.locator('#ai-profile-new').click()
  await page.locator('#ai-profile-name').fill('外部写作')
  await page.locator('#ai-agent-select').click()
  await page.getByRole('option', { name: 'claude' }).click()
  // Model-only external: no BYOK fields and no key fields.
  await expect(page.locator('#ai-byok-switch')).toBeVisible()
  await expect(page.locator('#ai-baseurl-input')).toHaveCount(0)
  await expect(page.locator('#ai-apikey-input')).toHaveCount(0)
  await page.locator('#ai-model-input').fill('claude-fable-5')
  await page.locator('#ai-profile-save').click()
  await expect(page.locator('.el-message').filter({ hasText: '配置已保存' })).toBeVisible({ timeout: 10000 })

  // Saved state comes back from the main process: the profile is known and
  // the active pointer can move to it.
  await page.locator('#ai-profile-set-active').click()
  await expect(page.locator('.el-message').filter({ hasText: '已切换当前配置' })).toBeVisible({ timeout: 10000 })
})

test('the connection test runs a real one-turn probe and reports the verdict', async () => {
  // The draft currently edits 外部写作 (model-only external claude). The
  // stand-in emits a successful one-turn stream → verdict 连接成功.
  await page.locator('#ai-profile-test').click()
  await expect(
    page.locator('.el-message').filter({ hasText: '连接成功' })
  ).toBeVisible({ timeout: 60000 })
})

test('built-in zhixia draft shows the capability-required fields', async () => {
  await page.locator('#ai-profile-select').click()
  await page.getByRole('option', { name: /默认/ }).click()
  // Built-in agent: provider + BYOK-only fields visible; BYOK toggle absent.
  await expect(page.locator('#ai-provider-select')).toBeVisible()
  await expect(page.locator('#ai-baseurl-input')).toBeVisible()
  await expect(page.locator('#ai-apikey-input')).toBeVisible()
  await expect(page.locator('#ai-byok-switch')).toHaveCount(0)
})
