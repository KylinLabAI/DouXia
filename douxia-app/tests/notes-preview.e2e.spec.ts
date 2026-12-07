/**
 * TODO-012 E2E (knowledge-note-generation.md §12.3): the「预览」button opens the
 * in-app NotePreviewDialog and renders the note file's Markdown through
 * marked + DOMPurify — not `shell.openPath` handing the file to an external
 * program as raw text.
 *
 * Red-first: before the fix this spec fails at the `note-preview-dialog`
 * visibility assertion (the old flow opens the OS default app instead).
 *
 * Run: npm run test:e2e   (builds ./out then `npx playwright test`)
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdtempSync, writeFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'

let electronApp: ElectronApplication
let page: Page
let noteDir: string

const runId = Date.now()
const CONV_ID = `e2e-preview-${runId}`
const TITLE = `E2E 预览 ${runId}`
const SINGLE_TITLE = '预览测试笔记'
const FOLDER_TITLE = '预览合集'

test.beforeAll(async () => {
  noteDir = mkdtempSync(join(tmpdir(), 'douxia-note-preview-e2e-'))
  writeFileSync(
    join(noteDir, 'preview-single.md'),
    `# ${SINGLE_TITLE}\n\n这是 **Markdown** 正文，含 *强调*。\n`,
    'utf-8'
  )
  writeFileSync(join(noteDir, 'README.md'), `# ${FOLDER_TITLE}\n\n- 总览\n- 深入\n`, 'utf-8')
  writeFileSync(join(noteDir, '01-overview.md'), '# Overview\n\n子文档正文。\n', 'utf-8')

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

  // Seed the conversation + two note records (single & folder shape) through
  // the app's own DB handle, pointing at the temp files written above.
  const seedError = await electronApp.evaluate(
    (_electron: unknown, opts: { convId: string; title: string; noteDir: string; singleTitle: string; folderTitle: string }) => {
      try {
        const db = (globalThis as any).__douxia_db
        db.prepare('DELETE FROM generated_notes WHERE local_folder = ?').run(opts.noteDir)
        db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-preview-%'").run()
        const id = opts.convId
        db.prepare(
          `INSERT INTO conversations
             (id, doubao_id, vendor, vendor_id, title, source_url, status,
              message_count, max_msg_index, import_stage, group_name,
              created_at, updated_at)
           VALUES (?, NULL, 'doubao', ?, ?, NULL, 'active',
                   1, 1, 'full', NULL,
                   datetime('now','localtime'), datetime('now','localtime'))`
        ).run(id, id, opts.title)
        db.prepare(
          `INSERT INTO messages (id, conversation_id, role, content, seq_order)
           VALUES (?, ?, 'user', ?, 0)`
        ).run(`${id}-m0`, id, '预览测试消息')
        db.prepare(
          `INSERT INTO generated_notes
             (title, format, repo_url, local_folder, rel_paths, source_conversation_ids, content_hash)
           VALUES (?, 'single', NULL, ?, ?, ?, NULL)`
        ).run(opts.singleTitle, opts.noteDir, JSON.stringify(['preview-single.md']), JSON.stringify([id]))
        db.prepare(
          `INSERT INTO generated_notes
             (title, format, repo_url, local_folder, rel_paths, source_conversation_ids, content_hash)
           VALUES (?, 'folder', NULL, ?, ?, ?, NULL)`
        ).run(opts.folderTitle, opts.noteDir, JSON.stringify(['README.md', '01-overview.md']), JSON.stringify([id]))
        return null
      } catch (e: any) {
        return `seed failed: ${e && e.message}`
      }
    },
    { convId: CONV_ID, title: TITLE, noteDir, singleTitle: SINGLE_TITLE, folderTitle: FOLDER_TITLE }
  )
  expect(seedError, String(seedError)).toBeNull()

  // The list fetched during boot predates the seed — reload and enter the
  // seeded conversation's detail page directly.
  await page.reload()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)
  await page.evaluate((id: string) => {
    window.location.hash = `#/manage/detail/${id}`
  }, CONV_ID)
  await page.waitForTimeout(1000)
})

test.afterAll(async () => {
  if (electronApp) {
    try {
      await electronApp.evaluate((_electron: unknown, opts: { noteDir: string }) => {
        const db = (globalThis as any).__douxia_db
        if (!db) return
        db.prepare('DELETE FROM generated_notes WHERE local_folder = ?').run(opts.noteDir)
        db.prepare("DELETE FROM conversations WHERE vendor_id LIKE 'e2e-preview-%'").run()
      }, { noteDir })
    } catch {
      // best-effort cleanup
    }
    await electronApp.close()
  }
  if (noteDir) rmSync(noteDir, { recursive: true, force: true })
})

test('预览 opens the in-app dialog and renders the markdown (not raw text)', async () => {
  test.setTimeout(120000)

  const item = page
    .locator('[data-testid="detail-note-item"]')
    .filter({ hasText: SINGLE_TITLE })
    .first()
  await expect(item).toBeVisible({ timeout: 15000 })
  await item.locator('[data-testid="detail-note-preview"]').click()

  const dialog = page.locator('[data-testid="note-preview-dialog"]')
  await expect(dialog).toBeVisible({ timeout: 15000 })

  // Markdown went through marked: the H1 renders as an element, the source
  // marker `#` is gone and nothing is dumped into a raw <pre> block.
  const body = dialog.locator('[data-testid="note-preview-markdown"]')
  await expect(body.locator('h1')).toHaveText(SINGLE_TITLE, { timeout: 10000 })
  await expect(body.locator('pre')).toHaveCount(0)
  await expect(body).toContainText('Markdown')
  await expect(body).not.toContainText('# ')

  // Close before the next test — the modal overlay would intercept its clicks.
  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden({ timeout: 5000 })
})

test('folder-shaped note switches files with tabs inside the dialog', async () => {
  test.setTimeout(120000)

  const item = page
    .locator('[data-testid="detail-note-item"]')
    .filter({ hasText: FOLDER_TITLE })
    .first()
  await expect(item).toBeVisible({ timeout: 15000 })
  await item.locator('[data-testid="detail-note-preview"]').click()

  const dialog = page.locator('[data-testid="note-preview-dialog"]')
  await expect(dialog).toBeVisible({ timeout: 15000 })

  // First tab (README.md) renders on open; the second loads on demand.
  const body = dialog.locator('[data-testid="note-preview-markdown"]')
  await expect(body.locator('h1')).toHaveText(FOLDER_TITLE, { timeout: 10000 })

  await dialog.locator('.el-tabs__item', { hasText: '01-overview.md' }).click()
  await expect(body.locator('h1')).toHaveText('Overview', { timeout: 10000 })

  await page.keyboard.press('Escape')
  await expect(dialog).toBeHidden({ timeout: 5000 })
})

test('deleted note file shows the regenerate guidance + external-open fallback', async () => {
  test.setTimeout(120000)

  // The dialog caches per-session state only — closing resets it, so deleting
  // the file on disk makes the next open re-fetch and hit FILE_MISSING.
  rmSync(join(noteDir, 'preview-single.md'), { force: true })
  await page.keyboard.press('Escape')

  const item = page
    .locator('[data-testid="detail-note-item"]')
    .filter({ hasText: SINGLE_TITLE })
    .first()
  await expect(item).toBeVisible({ timeout: 15000 })
  await item.locator('[data-testid="detail-note-preview"]').click()

  const dialog = page.locator('[data-testid="note-preview-dialog"]')
  await expect(dialog).toBeVisible({ timeout: 15000 })

  // TODO-009 mapping: FILE_MISSING surfaces the regenerate guidance. The e2e
  // profile may run in English — keep the assertion locale-neutral.
  const errBox = dialog.locator('[data-testid="note-preview-error"]')
  await expect(errBox).toBeVisible({ timeout: 15000 })
  expect(await errBox.textContent()).toMatch(/Regenerate|重新生成/)

  // The old external-open capability survives as the in-dialog fallback entry.
  await expect(dialog.locator('[data-testid="note-preview-open-external"]')).toBeVisible()
})
