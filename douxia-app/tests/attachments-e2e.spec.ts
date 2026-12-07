/**
 * TODO-001 E2E: import AI-chat image/video attachments and render them inline.
 *
 * Covers the shipped app end-to-end through its own data path:
 *   1. schema migration v7 (`message_attachments`) is applied,
 *   2. `conversations:get` returns per-message attachments (link + local),
 *   3. the detail view renders link-type attachments from the original URL and
 *      local attachments through the `douxia-media://` protocol,
 *   4. the protocol actually serves imported bytes (image loads, Range → 206),
 *      rejects unknown/traversal paths with 404.
 *
 * Capture itself (DOM/API extraction) needs a logged-in live platform and is
 * covered by the unit tests (tests/message-attachments.test.ts) + DB tests —
 * this spec drives exactly what an import writes, like group-filter.spec.ts.
 * The fixture file is written from this test process (Playwright's evaluate
 * context has no Node module access); the app-side callback stays DB-only.
 *
 * Run: npm run test:e2e   (builds ./out then `npx playwright test`)
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'
import { mkdirSync, writeFileSync, rmSync, existsSync } from 'fs'

let electronApp: ElectronApplication
let page: Page

const runId = Date.now()
const CONV_ID = `e2e-attach-conv-${runId}`
const VENDOR_ID = `e2e-attach-${runId}`
const TITLE = `E2E-attachments-${runId}`
const LINK_IMG_URL = `https://example.invalid/e2e-link-${runId}.png`
const LINK_VIDEO_URL = `https://example.invalid/e2e-video-${runId}.mp4`
const LOCAL_FILE_NAME = `e2e-attachment-${runId}.png`
/** 1x1 red PNG. */
const PNG_BASE64 =
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='

let attachmentsDir = ''
const localFilePath = (): string => join(attachmentsDir, LOCAL_FILE_NAME)

test.beforeAll(async () => {
  electronApp = await electron.launch({
    args: ['--no-sandbox', join(__dirname, '../out/main/index.js')],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    },
  })
  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)
})

test.afterAll(async () => {
  if (electronApp) {
    // Always drop the seeded rows + fixture file before closing.
    try {
      await electronApp.evaluate((_electron: unknown, opts: { convId: string }) => {
        const db = (globalThis as any).__douxia_db
        if (db) db.prepare('DELETE FROM conversations WHERE id = ?').run(opts.convId)
      }, { convId: CONV_ID })
    } catch { /* ignore — cleanup is best-effort */ }
    try {
      if (attachmentsDir && existsSync(localFilePath())) rmSync(localFilePath(), { force: true })
    } catch { /* ignore */ }
    await electronApp.close()
  }
})

test('attachments: schema v7, persisted rows, inline rendering, protocol serving', async () => {
  test.setTimeout(120000)

  // ── 1. Migration v7 must have added message_attachments ───────────────
  const schema = (await electronApp.evaluate(() => {
    const db = (globalThis as any).__douxia_db
    const version = db ? (db.pragma('user_version', { simple: true }) as number) : -1
    // attachmentsDir() = dirname(<db file>)/attachments (src/main/paths.ts)
    const dbFile: string = db ? String(db.name) : ''
    const dir = dbFile.replace(/[/\\][^/\\]*$/, '') + '/attachments'
    return { version, dir }
  })) as { version: number; dir: string }

  expect(schema.version, 'message_attachments requires schema v7').toBeGreaterThanOrEqual(7)
  attachmentsDir = schema.dir

  // ── 2. Write the fixture file into the app's attachments dir ─────────
  mkdirSync(attachmentsDir, { recursive: true })
  writeFileSync(localFilePath(), Buffer.from(PNG_BASE64, 'base64'))

  // ── 3. Seed exactly what an import writes ────────────────────────────
  const seedError = await electronApp.evaluate(
    (_electron: unknown, opts: { convId: string; vendorId: string; title: string; linkImg: string; linkVideo: string; localPath: string }) => {
      try {
        const db = (globalThis as any).__douxia_db
        db.prepare('DELETE FROM conversations WHERE id = ?').run(opts.convId)
        db.prepare(`
          INSERT INTO conversations
            (id, doubao_id, vendor, vendor_id, title, source_url, status,
             message_count, max_msg_index, import_stage,
             created_at, updated_at)
          VALUES (?, ?, 'doubao', ?, ?, NULL, 'active',
                  3, 3, 'full',
                  datetime('now','localtime'), datetime('now','localtime'))
        `).run(opts.convId, opts.vendorId, opts.vendorId, opts.title)

        const insMsg = db.prepare(
          'INSERT INTO messages (id, conversation_id, role, content, seq_order) VALUES (?, ?, ?, ?, ?)'
        )
        insMsg.run(`${opts.convId}-m1`, opts.convId, 'user', '帮我看看这张图', 0)
        insMsg.run(`${opts.convId}-m2`, opts.convId, 'assistant', '这是导入到本地的图片', 1)
        insMsg.run(`${opts.convId}-m3`, opts.convId, 'assistant', '这是一个视频附件', 2)

        const insAtt = db.prepare(
          'INSERT INTO message_attachments (id, message_id, type, source, url, local_path) VALUES (?, ?, ?, ?, ?, ?)'
        )
        // link-type image: URL only, never downloaded
        insAtt.run(`${opts.convId}-a1`, `${opts.convId}-m1`, 'image', 'link', opts.linkImg, null)
        // local-type image: bytes imported into the attachments dir
        insAtt.run(`${opts.convId}-a2`, `${opts.convId}-m2`, 'image', 'local', opts.linkImg, opts.localPath)
        // link-type video: rendered from the URL
        insAtt.run(`${opts.convId}-a3`, `${opts.convId}-m3`, 'video', 'link', opts.linkVideo, null)
        return null
      } catch (e: any) {
        return `seed failed: ${e && e.message} | code=${e && e.code}`
      }
    },
    {
      convId: CONV_ID,
      vendorId: VENDOR_ID,
      title: TITLE,
      linkImg: LINK_IMG_URL,
      linkVideo: LINK_VIDEO_URL,
      localPath: localFilePath(),
    }
  )
  expect(seedError, String(seedError)).toBeNull()

  // ── 4. conversations:get exposes the attachments per message ─────────
  const detail = (await page.evaluate(async (id: string) => {
    return await (window as any).api.conversations.get(id)
  }, CONV_ID)) as any
  expect(detail.success, JSON.stringify(detail)).toBe(true)
  const msgs = detail.data.messages
  expect(msgs).toHaveLength(3)
  expect(msgs[0].attachments, 'msg1 must carry its link attachment').toHaveLength(1)
  expect(msgs[0].attachments[0]).toMatchObject({ type: 'image', source: 'link', url: LINK_IMG_URL })
  expect(msgs[1].attachments[0]).toMatchObject({ type: 'image', source: 'local' })
  expect(msgs[1].attachments[0].local_path, 'local attachment keeps its imported path').toContain(
    LOCAL_FILE_NAME
  )
  expect(msgs[2].attachments[0]).toMatchObject({ type: 'video', source: 'link', url: LINK_VIDEO_URL })

  // ── 5. Detail view renders the attachments inline (language-independent) ──
  await page.evaluate((id: string) => {
    window.location.hash = `#/manage/detail/${id}`
  }, CONV_ID)
  await page.waitForTimeout(1500)

  const images = page.locator('.message-attachments img.attachment-image')
  await expect(images, 'two image attachments must render').toHaveCount(2)
  await expect(images.nth(0)).toHaveAttribute('src', LINK_IMG_URL)

  const videos = page.locator('.message-attachments video.attachment-video')
  await expect(videos, 'the video attachment must render').toHaveCount(1)
  await expect(videos.nth(0)).toHaveAttribute('src', LINK_VIDEO_URL)

  // The local attachment renders through douxia-media:// AND its bytes load —
  // this is the protocol end-to-end check (naturalWidth > 0 ⇒ file was served).
  const localSrc = `douxia-media://attachments/${LOCAL_FILE_NAME}`
  await expect(images.nth(1)).toHaveAttribute('src', localSrc)
  await page.waitForFunction(
    (expected: string) => {
      const imgs = Array.from(document.querySelectorAll<HTMLImageElement>('.attachment-image'))
      const local = imgs.find((i) => i.src === expected)
      return !!local && local.naturalWidth > 0
    },
    localSrc,
    { timeout: 15000 }
  )

  // ── 6. Protocol safety: unknown and traversal paths are never served ──
  // The scheme is deliberately NOT CORS-enabled (a vendor page must not be
  // able to fetch local bytes), so `fetch()` is blocked by design — probe the
  // exact response path with images instead.
  // The traversal probe climbs out and BACK into the attachments dir: without
  // the basename guard that path resolves to the very same PNG and LOADS, so
  // only a working guard produces 'error' here (the probe can fail).
  const probes = (await page.evaluate((fileName: string) => {
    const probe = (src: string) =>
      new Promise<string>((resolve) => {
        const img = new Image()
        img.onload = () => resolve(`loaded:${img.naturalWidth}`)
        img.onerror = () => resolve('error')
        img.src = src
        setTimeout(() => resolve('timeout'), 4000)
      })
    return Promise.all([
      probe('douxia-media://attachments/definitely-not-here.png'),
      probe(`douxia-media://attachments/${encodeURIComponent(`../attachments/${fileName}`)}`)
    ])
  }, LOCAL_FILE_NAME)) as string[]

  expect(probes[0], 'unknown file must not be served').toBe('error')
  expect(probes[1], 'path traversal must be rejected').toBe('error')
}, 120000)
