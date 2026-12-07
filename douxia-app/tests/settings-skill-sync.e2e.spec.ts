/**
 * TODO-007 E2E: the Settings 「技能同步」card.
 *
 * The folder picker is a native dialog a browser driver cannot drive, so the
 * source folder is seeded through the same `notes:config-set` path the picker
 * writes to. Everything else — the button, the IPC round trip, the whitelist
 * copy into userData, the success/failure feedback — runs in the real built app.
 *
 * userData is redirected to a scratch dir: a sync must never overwrite the
 * developer's real app-data skill copy with test bytes (AGENTS.md temp rule).
 *
 * Run: npm run test:e2e
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { dirname, join } from 'path'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'

let electronApp: ElectronApplication
let page: Page
let rootDir: string
let userDataDir: string

// The runtime whitelist, spelled out on purpose: a silent broadening of what
// the app embeds must fail here.
const WHITELIST = [
  'SKILL.md',
  'references/folder-based-guide-format.md',
  'references/simple-brief-doc-format.md',
  'references/single-doc-format.md',
  'references/visual-assets.md'
]
const EXCLUDED = ['README.md', 'references/add_bottom_nav.py', 'evals']

function makeSource(dir: string, skip: string[] = []): string {
  mkdirSync(join(dir, 'references'), { recursive: true })
  for (const rel of [...WHITELIST, ...EXCLUDED]) {
    if (skip.includes(rel)) continue
    const abs = join(dir, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, `# e2e ${rel}\n`, 'utf-8')
  }
  return dir
}

async function setSkillSource(sourceDir: string) {
  // The preload bridge is exposed during window setup — never race it.
  await page.waitForFunction(() => !!(window as any).api?.notes)
  await page.evaluate((src) => {
    return (window as any).api.notes.configSet({ note_skill_source: src })
  }, sourceDir)
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(1000)
  // Drive the route through the tab bar: a bare hash assignment right after a
  // reload is swallowed while the router restores the previous route. Index 2 is
  // the 设置 tab, so this stays valid whichever UI locale the host profile has.
  await page.locator('.tabs .tab').nth(2).click()
  await page.locator('[data-testid="settings-tab-knowledge"]').waitFor({ state: 'visible', timeout: 15000 })
  // TODO-010: the 「技能同步」 card now lives in the 知识笔记 group, and a group
  // pane is mounted lazily — open the group before touching the card.
  await page.locator('[data-testid="settings-tab-knowledge"]').click()
  await page.waitForTimeout(500)
}

test.beforeAll(async () => {
  rootDir = mkdtempSync(join(tmpdir(), 'douxia-skill-sync-e2e-'))
  userDataDir = join(rootDir, 'userdata')
  mkdirSync(userDataDir, { recursive: true })
  makeSource(join(rootDir, 'complete'))
  makeSource(join(rootDir, 'incomplete'), ['references/visual-assets.md'])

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
  await page.waitForTimeout(2000)

  // Point every sync write at the scratch dir before any sync runs.
  const redirected = await electronApp.evaluate((_electron: any, dir: string) => {
    _electron.app.setPath('userData', dir)
    return _electron.app.getPath('userData')
  }, userDataDir)
  expect(redirected).toBe(userDataDir)
})

test.afterAll(async () => {
  if (electronApp) {
    try {
      await page.evaluate(() => (window as any).api.notes.configSet({ note_skill_source: '' }))
    } catch {
      // best-effort cleanup
    }
    await electronApp.close()
  }
  if (rootDir) rmSync(rootDir, { recursive: true, force: true })
})

test('an incomplete source is refused and nothing is written', async () => {
  test.setTimeout(120000)
  await setSkillSource(join(rootDir, 'incomplete'))

  await page.locator('[data-testid="skill-sync"]').click()
  const message = page.locator('.el-message--error')
  await expect(message).toBeVisible({ timeout: 15000 })
  await expect(message).toContainText('visual-assets.md')

  expect(existsSync(join(userDataDir, 'skills')), 'no skill dir on an incomplete source').toBe(false)
})

test('a complete source syncs the whitelist and reports success', async () => {
  test.setTimeout(120000)
  await setSkillSource(join(rootDir, 'complete'))

  await page.locator('[data-testid="skill-sync"]').click()
  const message = page.locator('.el-message--success')
  await expect(message).toBeVisible({ timeout: 15000 })
  // Language-independent (the app's locale comes from the host profile): the
  // run reports 5 copied and 3 skipped. The disk checks below are the contract.
  await expect(message).toContainText('5')
  await expect(message).toContainText('3')

  const dest = join(userDataDir, 'skills', 'create-knowledge-doc')
  for (const rel of WHITELIST) {
    const abs = join(dest, rel)
    expect(existsSync(abs), `expected ${rel}`).toBe(true)
    expect(readFileSync(abs, 'utf-8')).toBe(`# e2e ${rel}\n`)
  }
  // The whitelist is closed: the upstream extras must not have been embedded.
  for (const rel of EXCLUDED) {
    expect(existsSync(join(dest, rel)), `must not copy ${rel}`).toBe(false)
  }
})

test('「重置为默认」 clears the override so the default shows as the placeholder again', async () => {
  test.setTimeout(120000)
  await setSkillSource(join(rootDir, 'complete'))

  const input = page.locator('[data-testid="skill-source-input"]')
  await expect(input).toHaveValue(join(rootDir, 'complete'))
  const resetBtn = page.locator('[data-testid="skill-source-reset"]')
  await expect(resetBtn).toBeVisible()

  await resetBtn.click()

  // The override is gone …
  const config = await page.evaluate(() => (window as any).api.notes.configGet())
  expect(config.data.note_skill_source, 'override cleared').toBe('')
  // … so the field is empty and the built-in default is the placeholder …
  await expect(input).toHaveValue('')
  await expect(input).toHaveAttribute('placeholder', config.data.skill_source_default)
  // … and there is nothing left to reset.
  await expect(resetBtn).toHaveCount(0)
})
