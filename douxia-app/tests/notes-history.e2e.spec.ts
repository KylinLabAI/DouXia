/**
 * Phase 3 E2E (knowledge-note-generation.md §9/§13): the note history
 * surface. After a real UI generation run the record must show up under
 * 「知识笔记」, and with auto-push enabled the run must produce a commit in the
 * target Git repo (local commit + push to the bare remote).
 *
 * Only the AI hop is canned (zhixia stand-in binary — TODO-044); IPC → merge →
 * write → `generated_notes` → git all run in the real app build.
 *
 * Run: npm run test:e2e   (builds ./out then `npx playwright test`)
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, existsSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { createZhixiaStandin, aiProfileSettingsRows } from './helpers/zhixia-standin'

let electronApp: ElectronApplication
let page: Page
let repoDir: string
let bareDir: string
let rootDir: string
let zhixiaDir: string
let snapshot: Record<string, string | null> = {}
let standin: ReturnType<typeof createZhixiaStandin>

const runId = Date.now()
const TITLE = `E2E-history-seed-${runId}`
const VENDOR_ID = `e2e-history-${runId}`
const NOTE_TITLE = `E2E 历史笔记 ${runId}`

const MANIFEST = JSON.stringify({
  title: NOTE_TITLE,
  topic_slug: 'e2e-history',
  files: [
    {
      rel_path: 'history-note.md',
      content: `# ${NOTE_TITLE}\n\n由 e2e-notes-history 生成（run ${runId}）。`
    }
  ]
})

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'E2E',
      GIT_AUTHOR_EMAIL: 'e2e@example.com',
      GIT_COMMITTER_NAME: 'E2E',
      GIT_COMMITTER_EMAIL: 'e2e@example.com'
    }
  })
}

test.beforeAll(async () => {
  if (process.platform === 'win32') test.skip(true, 'POSIX stand-in script')
  rootDir = mkdtempSync(join(tmpdir(), 'douxia-notes-history-e2e-'))
  zhixiaDir = mkdtempSync(join(tmpdir(), 'douxia-e2e-zhixia-history-'))
  standin = createZhixiaStandin(zhixiaDir, MANIFEST)
  bareDir = join(rootDir, 'remote.git')
  repoDir = join(rootDir, 'work')
  git(['init', '--bare', bareDir], rootDir)
  git(['clone', bareDir, repoDir], rootDir)
  git(['config', 'user.email', 'e2e@example.com'], repoDir)
  git(['config', 'user.name', 'E2E'], repoDir)
  writeFileSync(join(repoDir, 'README.md'), '# notes\n', 'utf-8')
  git(['add', 'README.md'], repoDir)
  git(['commit', '-m', 'chore: init'], repoDir)
  git(['push', '-u', 'origin', 'HEAD'], repoDir)

  electronApp = await electron.launch({
    args: ['--no-sandbox', join(__dirname, '../out/main/index.js')],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      // Strict stand-in override (TODO-044): AI answers come from the canned
      // file; no real CLI/model, no keystore write.
      DOUXIA_ZHIXIA_CLI: standin.bin,
      FAKE_CONTENT_FILE: standin.contentFile
    }
  })
  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)

  const seedError = await electronApp.evaluate(
    (_electron: unknown, opts: { vendorId: string; title: string }) => {
      try {
        const db = (globalThis as any).__douxia_db
        db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-history-%'").run()
        const id = opts.vendorId
        db.prepare(
          `INSERT INTO conversations
             (id, doubao_id, vendor, vendor_id, title, source_url, status,
              message_count, max_msg_index, import_stage, group_name,
              created_at, updated_at)
           VALUES (?, NULL, 'doubao', ?, ?, NULL, 'active',
                   2, 2, 'full', NULL,
                   datetime('now','localtime'), datetime('now','localtime'))`
        ).run(id, id, opts.title)
        db.prepare(
          `INSERT INTO messages (id, conversation_id, role, content, seq_order)
           VALUES (?, ?, 'user', ?, 0)`
        ).run(`${id}-m0`, id, '什么是 CSRF？')
        db.prepare(
          `INSERT INTO messages (id, conversation_id, role, content, seq_order)
           VALUES (?, ?, 'assistant', ?, 1)`
        ).run(`${id}-m1`, id, 'CSRF 是跨站请求伪造，需校验 token。')
        return null
      } catch (e: any) {
        return `seed failed: ${e && e.message}`
      }
    },
    { vendorId: VENDOR_ID, title: TITLE }
  )
  expect(seedError, String(seedError)).toBeNull()

  const SETTINGS_KEYS = [
    'ai_provider',
    'ai_credentials',
    'ai_profiles',
    'ai_active_profile',
    'note_local_folder',
    'note_repo_url',
    'note_default_format',
    'note_git_auto_push',
    'note_subdir_by_topic'
  ]
  snapshot = (await electronApp.evaluate((_electron: unknown, keys: string[]) => {
    const db = (globalThis as any).__douxia_db
    const out: Record<string, string | null> = {}
    for (const k of keys) {
      const row = db.prepare('SELECT value FROM settings WHERE key = ?').get(k) as
        | { value: string }
        | undefined
      out[k] = row ? row.value : null
    }
    return out
  }, SETTINGS_KEYS)) as Record<string, string | null>

  const cfgError = await electronApp.evaluate(
    (_electron: unknown, opts: { repoDir: string; bareDir: string; profileRows: Array<[string, string]> }) => {
      try {
        const db = (globalThis as any).__douxia_db
        const set = (k: string, v: string) =>
          db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v)
        for (const [k, v] of opts.profileRows) set(k, v)
        set('note_local_folder', opts.repoDir)
        set('note_repo_url', opts.bareDir)
        set('note_default_format', 'auto')
        set('note_git_auto_push', 'true')
        set('note_subdir_by_topic', 'false')
        return null
      } catch (e: any) {
        return `config failed: ${e && e.message}`
      }
    },
    { repoDir, bareDir, profileRows: aiProfileSettingsRows() }
  )
  expect(cfgError, String(cfgError)).toBeNull()

  // Stub the AI answer at the binary boundary (stand-in reads the canned file).
  standin.setContent(MANIFEST)

  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)
  await page.evaluate(() => {
    window.location.hash = '#/manage'
  })
  await page.waitForTimeout(1000)
})

test.afterAll(async () => {
  if (electronApp) {
    try {
      await electronApp.evaluate(
        (_electron: unknown, opts: { snap: Record<string, string | null>; repoDir: string }) => {
          const db = (globalThis as any).__douxia_db
          if (!db) return
          db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-history-%'").run()
          db.prepare('DELETE FROM generated_notes WHERE local_folder = ?').run(opts.repoDir)
          for (const [k, v] of Object.entries(opts.snap)) {
            if (v === null) {
              db.prepare('DELETE FROM settings WHERE key = ?').run(k)
            } else {
              db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v)
            }
          }
        },
        { snap: snapshot, repoDir }
      )
    } catch {
      // best-effort cleanup
    }
    await electronApp.close()
  }
  if (rootDir) rmSync(rootDir, { recursive: true, force: true })
  if (zhixiaDir) rmSync(zhixiaDir, { recursive: true, force: true })
})

test('generation lands in the history view and pushes a commit to the note repo', async () => {
  test.setTimeout(180000)

  const row = page.locator('.el-table__row').filter({ hasText: TITLE })
  await expect(row).toBeVisible({ timeout: 15000 })
  await row.locator('.el-checkbox').first().click()
  const noteBtn = page.locator('[data-testid="generate-note-batch"]')
  await expect(noteBtn).toBeEnabled()
  await noteBtn.click()

  const confirmBtn = page.locator('[data-testid="generate-note-confirm"]')
  await expect(confirmBtn).toBeVisible()
  await expect(confirmBtn).toBeEnabled()
  await confirmBtn.click()
  await expect(page.locator('.el-message--success')).toBeVisible({ timeout: 60000 })

  // The note file exists in the configured note repo …
  const written = join(repoDir, 'history-note.md')
  expect(existsSync(written), `expected ${written}`).toBe(true)
  expect(readFileSync(written, 'utf-8')).toContain(NOTE_TITLE)

  // … and auto-push produced a commit that reached the bare remote.
  expect(git(['log', '-1', '--pretty=%s'], repoDir).trim()).toBe(`docs(notes): ${NOTE_TITLE}`)
  expect(git(['rev-list', '--count', '--all'], bareDir).trim()).toBe('2')
  expect(git(['log', '--oneline', '--all'], bareDir)).toContain(NOTE_TITLE)

  // TODO-011: the detail-page note row shows the COMPLETE file path (name
  // included), with the full path as the hover tooltip.
  await page.evaluate((id: string) => {
    window.location.hash = `#/manage/detail/${id}`
  }, VENDOR_ID)
  const detailPath = page.locator('[data-testid="detail-note-path"]')
  await expect(detailPath).toBeVisible({ timeout: 15000 })
  await expect(detailPath).toHaveText(written)
  await expect(detailPath).toHaveAttribute('title', written)

  // The same run shows up in the history view (selectors are language-independent).
  await page.evaluate(() => {
    window.location.hash = '#/manage/notes'
  })
  await page.locator('.el-loading-mask').first().waitFor({ state: 'hidden', timeout: 15000 })
  const historyRow = page.locator('.el-table__row').filter({ hasText: NOTE_TITLE })
  await expect(historyRow).toBeVisible({ timeout: 15000 })
  await expect(historyRow.locator('[data-testid="note-format"]')).toBeVisible({ timeout: 15000 })
  await expect(historyRow.locator('[data-testid="note-open-folder"]')).toBeVisible({ timeout: 15000 })
  await expect(historyRow.locator('[data-testid="note-regenerate"]')).toBeVisible({ timeout: 15000 })

  // TODO-011: the history cell carries the COMPLETE file path (the ellipsis
  // is CSS-only, so the DOM text stays full).
  await expect(historyRow).toContainText(written)

  // Deleting the record keeps the file and the commit on disk.
  // The table refreshes behind an el-loading-mask: a click issued while it fades
  // out is swallowed, so let the mask leave the DOM before touching the row.
  await page.locator('.el-loading-mask').first().waitFor({ state: 'hidden', timeout: 15000 })
  await historyRow.locator('[data-testid="note-delete"]').click()
  await page.locator('.el-popconfirm__action .el-button--primary').click()
  await expect(page.locator('.el-table__row').filter({ hasText: NOTE_TITLE })).toHaveCount(0, {
    timeout: 15000
  })
  expect(existsSync(written), 'record removal must not delete the file').toBe(true)
  expect(git(['rev-list', '--count', '--all'], bareDir).trim()).toBe('2')
})
