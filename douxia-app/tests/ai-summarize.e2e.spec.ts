/**
 * TODO-044 E2E: one user-facing AI feature completes through the active profile.
 *
 * Seeds a scratch userData DB (one conversation + two messages) by running the
 * app's real database module headlessly, then launches the built app with a
 * stand-in `zhixia` binary (strict DOUXIA_ZHIXIA_CLI override — never a real
 * CLI/model). The seeded profile row marks the built-in agent as configured, so
 * the GUI journey is: conversation detail → AI 摘要 → the summary produced by
 * the stand-in agent event stream is rendered. This proves the AI task path
 * runs through the selected ZhiXia profile instead of raw provider HTTP.
 *
 * Run: npm run test:e2e
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { chmodSync, execFileSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

let electronApp: ElectronApplication
let page: Page
let scratchDir: string
let fakeDir: string

const CONV_ID = 'e2e-conv-0001'
const SUMMARY_TEXT = '这是 ZhiXia 测试摘要：对话讨论了端到端 AI 链路。'

function writeStandinBinary(dir: string): string {
  const bin = join(dir, 'zhixia-standin.mjs')
  writeFileSync(
    bin,
    `#!/usr/bin/env node
import { readFileSync } from 'fs'
const args = process.argv.slice(2)
let input = ''
try { input = readFileSync(0, 'utf8') } catch { input = '' }
const rf = process.env.FAKE_RECORD_FILE
if (rf) {
  appendRecord(rf, JSON.stringify({ argv: args, stdin: input, zhixiaEnvKeys: Object.keys(process.env).filter((k) => /^zhixia_/i.test(k)) }))
}
function appendRecord(file, line) {
  // lazy import to keep the top level free of side effects
  import('fs').then((fs) => fs.appendFileSync(file, line + '\\n'))
}
const mode = process.env.FAKE_MODE || 'ok'
if (args.includes('--secret-set')) process.exit(0)
if (args.includes('--list-tools')) {
  console.log(JSON.stringify([{ tool: 'zhixia', available: true, compatible: true, version: 'e2e', reason: '' }]))
  process.exit(0)
}
if (args.includes('--prompt-stdin')) {
  if (mode === 'fatal') process.exit(1)
  if (mode === 'timeout') process.exit(124)
  console.log(JSON.stringify({ schema_version: 1, type: 'run_start', run_id: 'r' }))
  console.log(JSON.stringify({ schema_version: 1, type: 'assistant_delta', text: ${JSON.stringify(SUMMARY_TEXT)} }))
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
  scratchDir = mkdtempSync(join(tmpdir(), 'douxia-e2e-ai-runner-'))
  fakeDir = mkdtempSync(join(tmpdir(), 'douxia-e2e-zhixia-ai-'))
  const fakeBin = writeStandinBinary(fakeDir)

  // Seed the scratch DB through the app's own database module (real schema +
  // real migrations), then insert one conversation with two messages.
  const appDir = join(__dirname, '..')
  execFileSync(
    process.execPath,
    [
      '-e',
      `
    require('esbuild-register/dist/node').register()
    const { initDatabase, getDb } = require('./src/main/database')
    initDatabase(process.env.E2E_DB_PATH)
    const db = getDb()
    db.prepare("INSERT INTO conversations (id, vendor, vendor_id, title, status, message_count) VALUES (?, 'doubao', 'e2e-1', 'E2E AI 链路测试对话', 'active', 2)").run(${JSON.stringify(CONV_ID)})
    const ins = db.prepare('INSERT INTO messages (id, conversation_id, role, content, seq_order) VALUES (?, ?, ?, ?, ?)')
    ins.run('m1', ${JSON.stringify(CONV_ID)}, 'user', '介绍一下豆匣的 AI 摘要功能', 1)
    ins.run('m2', ${JSON.stringify(CONV_ID)}, 'assistant', '豆匣可以用选定的 AI Agent 为对话生成中文摘要。', 2)
    db.prepare("INSERT INTO settings (key, value) VALUES ('ai_profiles', ?)").run(JSON.stringify([
      { name: '默认', agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://api.example.com/v1', model: 'e2e-model', hasKey: true }
    ]))
    db.prepare("INSERT INTO settings (key, value) VALUES ('ai_active_profile', '默认')").run()
    `
    ],
    {
      cwd: appDir,
      env: { ...process.env, E2E_DB_PATH: join(scratchDir, 'douxia.db') },
      stdio: 'pipe'
    }
  )

  electronApp = await electron.launch({
    args: ['--no-sandbox', join(__dirname, '../out/main/index.js')],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      DOUXIA_E2E: '1',
      DOUXIA_E2E_USER_DATA: scratchDir,
      DOUXIA_ZHIXIA_CLI: fakeBin,
      FAKE_MODE: 'ok',
      FAKE_RECORD_FILE: join(fakeDir, 'record.json')
    }
  })
  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForFunction(() => document.documentElement.dataset.douxiaBooted === '1', null, { timeout: 15000 })
  await page.waitForFunction(() => !!(window as any).api?.ai)
})

test.afterAll(async () => {
  if (electronApp) await electronApp.close()
  try {
    rmSync(scratchDir, { recursive: true, force: true })
    rmSync(fakeDir, { recursive: true, force: true })
  } catch {
    // best-effort cleanup
  }
})

test('the AI summary runs through the active profile and renders its result', async () => {
  await page.evaluate((id) => {
    window.location.hash = `#/manage/detail/${id}`
  }, CONV_ID)
  await expect(page.locator('.summary-card')).toHaveCount(0)

  // Trigger the user-facing AI feature: AI 摘要 on the conversation detail page.
  const summarizeBtn = page.locator('button').filter({ hasText: 'AI 摘要' })
  await expect(summarizeBtn).toBeVisible({ timeout: 15000 })
  await summarizeBtn.click()
  await expect(page.locator('.el-message').filter({ hasText: '摘要已生成' })).toBeVisible({ timeout: 60000 })

  // The summary text produced by the stand-in agent stream is rendered.
  await expect(page.locator('.summary-card')).toContainText(SUMMARY_TEXT)

  // The runner received the prompt via stdin (never argv) with a clean child env.
  const { readFileSync } = await import('fs')
  const recs = readFileSync(join(fakeDir, 'record.json'), 'utf8')
    .trim()
    .split('\n')
    .map((l) => JSON.parse(l as string))
  const run = recs.filter((r: any) => r.argv.includes('--prompt-stdin')).pop()
  expect(run).toBeTruthy()
  expect(run.argv.join(' ')).not.toContain('摘要')
  expect(run.stdin).toContain('输出要求')
  expect(run.zhixiaEnvKeys).toEqual([])
  expect(run.argv).toContain('--model-source')
  expect(run.argv).toContain('external')
})
