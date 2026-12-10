/**
 * TODO-013 E2E: 「重新生成」必须原地覆写原文件。
 *
 * 生成一次（清单 A，regen-note.md），再把 AI 换成一份「文件名漂移」的清单 B
 * （regen-note-v2.md）后点「重新生成」——目录里的文件集合必须保持不变
 * （仍然只有 regen-note.md，内容就地更新为清单 B），不得另存出第二个文件，
 * 历史记录也不得指向一个新路径。
 *
 * Only the AI hop is canned (main-process `fetch`); IPC → merge → write →
 * `generated_notes` all run in the real app build.
 *
 * Run: npm run test:e2e   (builds ./out then `npx playwright test`)
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, existsSync, readFileSync, readdirSync, rmSync, statSync } from 'fs'
import { tmpdir } from 'os'
import { createZhixiaStandin, aiProfileSettingsRows } from './helpers/zhixia-standin'

let electronApp: ElectronApplication
let page: Page
let noteDir: string
let rootDir: string
let zhixiaDir: string
let snapshot: Record<string, string | null> = {}
let standin: ReturnType<typeof createZhixiaStandin>

const runId = Date.now()
const TITLE = `E2E-regen-seed-${runId}`
const VENDOR_ID = `e2e-regen-${runId}`
const NOTE_TITLE = `E2E 重新生成笔记 ${runId}`
const MARKER_A = `marker-A-${runId}`
const MARKER_B = `marker-B-${runId}`

const MANIFEST_A = JSON.stringify({
  title: NOTE_TITLE,
  topic_slug: 'e2e-regen',
  files: [{ rel_path: 'regen-note.md', content: `# ${NOTE_TITLE}\n\n${MARKER_A}\n` }]
})

// Same note, drifted file name + different content — the pre-fix behaviour
// would write this as a SECOND file and leave the old one behind.
const MANIFEST_B = JSON.stringify({
  title: NOTE_TITLE,
  topic_slug: 'e2e-regen',
  files: [{ rel_path: 'regen-note-v2.md', content: `# ${NOTE_TITLE}\n\n${MARKER_B}\n` }]
})

/** Swap the canned AI answer at the binary boundary (stand-in reads the file). */
function stubManifest(manifest: string) {
  standin.setContent(manifest)
}

function listNoteFiles(): string[] {
  return readdirSync(noteDir)
    .filter((name) => statSync(join(noteDir, name)).isFile())
    .sort()
}

test.beforeAll(async () => {
  if (process.platform === 'win32') test.skip(true, 'POSIX stand-in script')
  rootDir = mkdtempSync(join(tmpdir(), 'douxia-notes-regen-e2e-'))
  noteDir = join(rootDir, 'notes')
  zhixiaDir = mkdtempSync(join(tmpdir(), 'douxia-e2e-zhixia-regen-'))
  standin = createZhixiaStandin(zhixiaDir, MANIFEST_A)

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
      FAKE_CONTENT_FILE: standin.contentFile,
      FAKE_RECORD_FILE: join(zhixiaDir, 'record.json')
    }
  })
  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)

  const seedError = await electronApp.evaluate(
    (_electron: unknown, opts: { vendorId: string; title: string }) => {
      try {
        const db = (globalThis as any).__douxia_db
        db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-regen-%'").run()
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
    (_electron: unknown, opts: { noteDir: string; profileRows: Array<[string, string]> }) => {
      try {
        const db = (globalThis as any).__douxia_db
        const set = (k: string, v: string) =>
          db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v)
        for (const [k, v] of opts.profileRows) set(k, v)
        set('note_local_folder', opts.noteDir)
        set('note_repo_url', '')
        set('note_default_format', 'auto')
        set('note_git_auto_push', 'false')
        set('note_subdir_by_topic', 'false')
        return null
      } catch (e: any) {
        return `config failed: ${e && e.message}`
      }
    },
    { noteDir, profileRows: aiProfileSettingsRows() }
  )
  expect(cfgError, String(cfgError)).toBeNull()

  stubManifest(MANIFEST_A)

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
        (_electron: unknown, opts: { snap: Record<string, string | null>; noteDir: string }) => {
          const db = (globalThis as any).__douxia_db
          if (!db) return
          db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-regen-%'").run()
          db.prepare('DELETE FROM generated_notes WHERE local_folder = ?').run(opts.noteDir)
          for (const [k, v] of Object.entries(opts.snap)) {
            if (v === null) {
              db.prepare('DELETE FROM settings WHERE key = ?').run(k)
            } else {
              db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v)
            }
          }
        },
        { snap: snapshot, noteDir }
      )
    } catch {
      // best-effort cleanup
    }
    await electronApp.close()
  }
  if (rootDir) rmSync(rootDir, { recursive: true, force: true })
  if (zhixiaDir) rmSync(zhixiaDir, { recursive: true, force: true })
})

test('regenerate overwrites the original file in place instead of saving a new one', async () => {
  test.setTimeout(180000)

  // ── Generate once with manifest A (file name: regen-note.md). ──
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
  await expect(page.locator('.el-message--success').last()).toBeVisible({ timeout: 60000 })

  const original = join(noteDir, 'regen-note.md')
  expect(existsSync(original), `expected ${original}`).toBe(true)
  expect(readFileSync(original, 'utf-8')).toContain(MARKER_A)
  expect(listNoteFiles()).toEqual(['regen-note.md'])

  // ── The AI now answers with a drifted file name (regen-note-v2.md). ──
  stubManifest(MANIFEST_B)

  await page.evaluate(() => {
    window.location.hash = '#/manage/notes'
  })
  const historyRow = page.locator('.el-table__row').filter({ hasText: NOTE_TITLE })
  await expect(historyRow).toBeVisible({ timeout: 15000 })
  // The generate-run toast may still be fading out — drop lingering toasts so
  // the success wait below can only match the REGENERATE's own toast (the AI
  // hop now goes through the zhixia runner, so it is no longer instantaneous).
  await page.evaluate(() => {
    document.querySelectorAll('.el-message').forEach((m) => m.remove())
  })
  await historyRow.locator('[data-testid="note-regenerate"]').click()
  await expect(page.locator('.el-message--success')).toBeVisible({ timeout: 60000 })

  // The file set on disk must be unchanged — no second file next to the old one.
  expect(listNoteFiles()).toEqual(['regen-note.md'])
  expect(existsSync(join(noteDir, 'regen-note-v2.md')), 'must not save a new file').toBe(false)

  // The original file was overwritten in place with the new content.
  expect(readFileSync(original, 'utf-8')).toContain(MARKER_B)
  expect(readFileSync(original, 'utf-8')).not.toContain(MARKER_A)

  // The history record still points at the original path.
  const relPaths = (await electronApp.evaluate((_electron: unknown, dir: string) => {
    const db = (globalThis as any).__douxia_db
    const row = db
      .prepare('SELECT rel_paths FROM generated_notes WHERE local_folder = ?')
      .get(dir) as { rel_paths: string } | undefined
    return row ? JSON.parse(row.rel_paths) : null
  }, noteDir)) as string[] | null
  expect(relPaths).toEqual(['regen-note.md'])

  // Still exactly one history row for this note.
  await expect(page.locator('.el-table__row').filter({ hasText: NOTE_TITLE })).toHaveCount(1)
})
