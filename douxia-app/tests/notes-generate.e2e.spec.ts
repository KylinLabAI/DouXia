/**
 * Phase 1 E2E (knowledge-note-generation.md §2/§11): the happy path of
 * 「生成知识笔记」 — batch-select a conversation in the real UI, confirm the
 * dialog, and assert a .md file lands in the configured note folder.
 *
 * The AI call is stubbed at the zhixia binary boundary (TODO-044: the main
 * process no longer calls providers over HTTP), so the full IPC → merge →
 * callAi → runner → JSON-manifest → write path runs against the real app build.
 *
 * Run: npm run test:e2e   (builds ./out then `npx playwright test`)
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, existsSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { createZhixiaStandin, aiProfileSettingsRows } from './helpers/zhixia-standin'

let electronApp: ElectronApplication
let page: Page
let noteDir: string
let snapshot: Record<string, string | null> = {}
let zhixiaDir: string
let standin: ReturnType<typeof createZhixiaStandin>

const runId = Date.now()
const TITLE = `E2E-seed-notes-${runId}`
const VENDOR_ID = `e2e-notes-${runId}`

const MANIFEST = JSON.stringify({
  title: 'E2E 测试笔记',
  topic_slug: 'e2e-topic',
  files: [
    {
      rel_path: 'e2e-note.md',
      content: `# E2E 测试笔记\n\n由 e2e-notes 生成（run ${runId}）。`
    }
  ]
})

// Phase 2 (plan §4.3): the folder shape — README index + numbered documents.
// No bottom-navigate block is emitted: the app appends it deterministically.
const FOLDER_MANIFEST = JSON.stringify({
  format: 'folder',
  title: 'E2E 主题合集',
  topic_slug: 'e2e-folder',
  files: [
    { rel_path: 'README.md', content: '# E2E 主题合集\n\n- 总览\n- 深入' },
    { rel_path: '01-overview.md', content: '# Overview\n\n总览正文。' },
    { rel_path: '02-deep-dive.md', content: '# Deep Dive\n\n深入正文。' }
  ]
})

test.beforeAll(async () => {
  if (process.platform === 'win32') test.skip(true, 'POSIX stand-in script')
  noteDir = mkdtempSync(join(tmpdir(), 'douxia-notes-e2e-'))
  zhixiaDir = mkdtempSync(join(tmpdir(), 'douxia-e2e-zhixia-notes-'))
  standin = createZhixiaStandin(zhixiaDir, MANIFEST)

  electronApp = await electron.launch({
    args: ['--no-sandbox', join(__dirname, '../out/main/index.js')],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
      // Strict stand-in override: the AI answers come from the canned file,
      // never from a real CLI/model, and no keystore write can happen.
      DOUXIA_ZHIXIA_CLI: standin.bin,
      FAKE_CONTENT_FILE: standin.contentFile
    }
  })
  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)

  // Seed one conversation with two messages through the app's own DB handle.
  const seedError = await electronApp.evaluate(
    (_electron: unknown, opts: { vendorId: string; title: string }) => {
      try {
        const db = (globalThis as any).__douxia_db
        db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-notes-%'").run()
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
        ).run(`${id}-m0`, id, '什么是 XSS？')
        db.prepare(
          `INSERT INTO messages (id, conversation_id, role, content, seq_order)
           VALUES (?, ?, 'assistant', ?, 1)`
        ).run(`${id}-m1`, id, 'XSS 是跨站脚本攻击，应做输出编码。')
        return null
      } catch (e: any) {
        return `seed failed: ${e && e.message}`
      }
    },
    { vendorId: VENDOR_ID, title: TITLE }
  )
  expect(seedError, String(seedError)).toBeNull()

  // Snapshot every setting this test touches (it runs against the developer's
  // real app DB — settings must be restored byte-for-byte afterwards).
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

  // Configure the active AI profile + note folder directly in the app DB (raw
  // SQL so the original values remain restorable). The profile row carries
  // `hasKey` only — no credential value is seeded, the migration never runs
  // (its marker exists), and the stand-in binary never touches the keystore.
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

  // Stub the AI answer at the binary boundary: the stand-in reads the canned
  // file at every spawn, so rewriting it switches the manifest.
  standin.setContent(MANIFEST)

  // The list fetched during boot predates the seed — reload and re-enter it.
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
      await electronApp.evaluate((_electron: unknown, opts: { snap: Record<string, string | null>; noteDir: string }) => {
        const db = (globalThis as any).__douxia_db
        if (!db) return
        db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-notes-%'").run()
        // Phase 3 records every generation run — drop the ones this test wrote.
        db.prepare('DELETE FROM generated_notes WHERE local_folder = ?').run(opts.noteDir)
        for (const [k, v] of Object.entries(opts.snap)) {
          if (v === null) {
            db.prepare('DELETE FROM settings WHERE key = ?').run(k)
          } else {
            db.prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(k, v)
          }
        }
      }, { snap: snapshot, noteDir })
    } catch {
      // best-effort cleanup
    }
    await electronApp.close()
  }
  if (noteDir) rmSync(noteDir, { recursive: true, force: true })
  if (zhixiaDir) rmSync(zhixiaDir, { recursive: true, force: true })
})

test('batch 生成知识笔记 writes a markdown file end-to-end', async () => {
  test.setTimeout(120000)

  // Wait for the seeded row in the conversation list.
  const row = page.locator('.el-table__row').filter({ hasText: TITLE })
  await expect(row).toBeVisible({ timeout: 15000 })

  // Select it → the batch bar gains the note button (testid = language-independent).
  await row.locator('.el-checkbox').first().click()
  const noteBtn = page.locator('[data-testid="generate-note-batch"]')
  await expect(noteBtn).toBeEnabled()
  await noteBtn.click()

  // Dialog opens; confirm enabled (folder preconfigured) and fires generation.
  const confirmBtn = page.locator('[data-testid="generate-note-confirm"]')
  await expect(confirmBtn).toBeVisible()
  await expect(confirmBtn).toBeEnabled()
  await confirmBtn.click()

  // Success toast + file on disk.
  await expect(page.locator('.el-message--success')).toBeVisible({ timeout: 60000 })

  const written = join(noteDir, 'e2e-note.md')
  expect(existsSync(written), `expected ${written}`).toBe(true)
  expect(readFileSync(written, 'utf-8')).toContain('E2E 测试笔记')

  // Design Phase 4 E2E: the source row gains the static「已生成」badge.
  await expect(row.locator('[data-testid="note-doc-badge"]')).toBeVisible({ timeout: 15000 })
})

test('生成知识笔记 supports the folder shape with README + bottom navigation', async () => {
  test.setTimeout(120000)

  // Re-stub the AI answer with a multi-file folder manifest.
  standin.setContent(FOLDER_MANIFEST)

  const row = page.locator('.el-table__row').filter({ hasText: TITLE })
  await expect(row).toBeVisible({ timeout: 15000 })
  const noteBtn = page.locator('[data-testid="generate-note-batch"]')
  if (await noteBtn.isDisabled()) await row.locator('.el-checkbox').first().click()
  await expect(noteBtn).toBeEnabled()
  await noteBtn.click()

  // Pick the folder shape explicitly (testid = language-independent).
  const folderRadio = page.locator('[data-testid="format-option-folder"]')
  await expect(folderRadio).toBeVisible()
  await folderRadio.click()
  await expect(folderRadio).toHaveClass(/is-checked/)

  // Drop the previous test's still-fading toast so the success wait below can
  // only match THIS run (the AI hop goes through the zhixia runner now).
  await page.evaluate(() => {
    document.querySelectorAll('.el-message').forEach((m) => m.remove())
  })
  await page.locator('[data-testid="generate-note-confirm"]').click()
  await expect(page.locator('.el-message--success')).toBeVisible({ timeout: 60000 })

  const readme = join(noteDir, 'README.md')
  const first = join(noteDir, '01-overview.md')
  const last = join(noteDir, '02-deep-dive.md')
  expect(existsSync(readme), `expected ${readme}`).toBe(true)
  expect(existsSync(first), `expected ${first}`).toBe(true)
  expect(existsSync(last), `expected ${last}`).toBe(true)

  // README indexes the guide and never carries the navigation block.
  expect(readFileSync(readme, 'utf-8')).toContain('# E2E 主题合集')
  expect(readFileSync(readme, 'utf-8')).not.toContain('|:---|---:|')

  // Every numbered document gained its previous/next navigation.
  const firstContent = readFileSync(first, 'utf-8')
  const lastContent = readFileSync(last, 'utf-8')
  expect(firstContent).toContain('| [← Back to README](README.md) | [Next: Deep Dive →](02-deep-dive.md) |')
  expect(firstContent.trimEnd().endsWith('|:---|---:|')).toBe(true)
  expect(lastContent).toContain('| [← Previous: Overview](01-overview.md) | [Back to README →](README.md) |')
})

test('detail page lists the notes in a 已生成知识笔记 block (§12.3)', async () => {
  test.setTimeout(60000)

  // Navigate to the seeded conversation's detail page.
  await page.evaluate((id: string) => {
    window.location.hash = `#/manage/detail/${id}`
  }, VENDOR_ID)
  await page.waitForTimeout(1000)

  const block = page.locator('[data-testid="detail-notes-block"]')
  await expect(block).toBeVisible({ timeout: 15000 })

  // Both prior generations produced one record each — the block lists them.
  const items = page.locator('[data-testid="detail-note-item"]')
  await expect(items.first()).toBeVisible({ timeout: 10000 })
  expect(await items.count()).toBeGreaterThanOrEqual(1)

  // Per-note row: title, format tag, folder and the four actions (§12.3).
  // Text assertions stay locale-neutral (the e2e profile may run in English).
  const firstItem = items.first()
  await expect(firstItem.locator('[data-testid="detail-note-title"]')).toContainText('E2E')
  const formatTag = (await firstItem.locator('.el-tag').first().textContent())?.trim()
  expect(['单文档', '主题合集', '简报', '智能选择', 'Single doc', 'Topic folder', 'Brief', 'Auto']).toContain(formatTag)
  await expect(firstItem).toContainText(noteDir)
  await expect(firstItem.locator('[data-testid="detail-note-preview"]')).toBeVisible()
  await expect(firstItem.locator('[data-testid="detail-note-regenerate"]')).toBeVisible()
})

test('list row flips to 需更新 after its source conversation changes (§12.5)', async () => {
  test.setTimeout(60000)

  // Mutate the seeded conversation's messages so the merged-prompt hash the
  // note stored at generation time no longer matches, and bump updated_at
  // past the note's created_at so the pre-filter lets the recompute run.
  const mutated = await electronApp.evaluate((_electron: unknown, convId: string) => {
    try {
      const db = (globalThis as any).__douxia_db
      db.prepare(
        "UPDATE messages SET content = content || '（e2e 追加：内容已变化）' WHERE conversation_id = ?"
      ).run(convId)
      db.prepare(
        "UPDATE conversations SET updated_at = datetime('now','localtime','+1 second') WHERE id = ?"
      ).run(convId)
      return null
    } catch (e: any) {
      return `mutate failed: ${e && e.message}`
    }
  }, VENDOR_ID)
  expect(mutated, String(mutated)).toBeNull()

  // Back to the list — a fresh mount refetches rows and re-queries the maps.
  await page.evaluate(() => {
    window.location.hash = '#/manage'
  })
  await page.waitForTimeout(1500)

  const row = page.locator('.el-table__row').filter({ hasText: TITLE })
  await expect(row).toBeVisible({ timeout: 15000 })
  await expect(row.locator('[data-testid="note-state-outdated"]')).toBeVisible({ timeout: 15000 })
  // The state machine is exclusive — the plain「已生成」badge yields to it.
  await expect(row.locator('[data-testid="note-doc-badge"]')).toHaveCount(0)
})
