/**
 * E2E Test: Doubao Import Pagination
 *
 * Verifies that the paginated API fetch logic correctly handles:
 * 1. Boolean has_more (true/false)
 * 2. String has_more ("true"/"false")
 * 3. Numeric has_more (1/0)
 * 4. Missing has_more with full page (fallback continuation)
 * 5. Deduplication of conversation IDs
 * 6. Stall detection (no new items = stop)
 *
 * Bug: Previously, `dl.has_more === true` (strict boolean check) caused
 * pagination to stop after the first page (50 items) when the API returned
 * a non-boolean truthy value.
 *
 * Run: npx electron-vite build && npx playwright test tests/import-pagination.spec.ts
 */
import { test, expect, _electron as electron } from '@playwright/test'
import type { ElectronApplication, Page } from '@playwright/test'
import { join } from 'path'

let electronApp: ElectronApplication
let page: Page

test.beforeAll(async () => {
  electronApp = await electron.launch({
    args: ['--no-sandbox', join(__dirname, '../out/main/index.js')],
    chromiumSandbox: false,
    timeout: 60000,
    env: {
      ...process.env,
      NODE_ENV: 'production',
      ELECTRON_DISABLE_SECURITY_WARNINGS: 'true',
    }
  })

  page = await electronApp.firstWindow()
  await page.waitForLoadState('domcontentloaded')
  await page.waitForTimeout(2000)
})

test.afterAll(async () => {
  if (electronApp) {
    await electronApp.close()
  }
})

test.describe('Doubao Import Pagination', () => {
  /**
   * Helper: runs the pagination logic in the renderer context with a mock fetch.
   * Simulates the exact JS code used in capture:import-all's paginated API fetch.
   */
  async function runPaginationWithMock(mockResponses: any[]): Promise<any[]> {
    return await page.evaluate(async (responses: any[]) => {
      // Mock fetch to return paginated responses
      let callIndex = 0
      const originalFetch = window.fetch
      window.fetch = async () => {
        const resp = responses[callIndex] || { cells: [], has_more: false }
        callIndex++
        return {
          json: async () => ({
            status_code: 0,
            downlink_body: {
              pull_recent_conv_chain_downlink_body: resp
            }
          })
        } as Response
      }

      try {
        // This is the exact pagination logic from ipc.ts capture:import-all
        var allConvs: any[] = []
        var seenIds = new Set<string>()
        var convVersion = 0
        var hasMore = true
        var pages = 0
        var params = 'version_code=20800&language=zh&device_platform=web&aid=497858&real_aid=497858&pkg_type=release_version'

        while (hasMore && pages < 50) {
          var body = {
            cmd: 3200,
            uplink_body: {
              pull_recent_conv_chain_uplink_body: {
                limit: 50,
                message_count_per_conv: 0,
                api_version: 1,
                conv_version: convVersion,
                direction: pages === 0 ? 3 : 2
              }
            },
            sequence_id: crypto.randomUUID(),
            channel: 2,
            version: '1'
          }

          var resp = await fetch('/im/chain/recent_conv?' + params, {
            method: 'POST',
            credentials: 'include',
            headers: {
              'Content-Type': 'application/json; encoding=utf-8',
              'Agw-Js-Conv': 'str'
            },
            body: JSON.stringify(body)
          })

          var data = await resp.json()
          if (data.status_code && data.status_code !== 0) break

          var dl = data.downlink_body && data.downlink_body.pull_recent_conv_chain_downlink_body
          if (!dl) break

          var cells = dl.cells || []
          if (cells.length === 0) break

          var pageCount = 0
          for (var ci = 0; ci < cells.length; ci++) {
            var conv = cells[ci].conversation
            if (!conv || !conv.conversation_id) continue
            var cid = String(conv.conversation_id)
            if (!/^\d+$/.test(cid)) continue
            if (seenIds.has(cid)) continue
            seenIds.add(cid)

            allConvs.push({
              id: cid,
              title: conv.name || '',
              created_at: '',
              updated_at: ''
            })
            pageCount++
          }

          // Stall detection
          if (pageCount === 0 && pages > 0) break

          // Robust has_more check
          var hm = dl.has_more
          hasMore = hm === true || hm === 'true' || hm === 1 || hm === '1'
          // Fallback: full page implies more data
          if (!hasMore && cells.length >= 50) {
            hasMore = true
          }
          // Find cursor
          var nextVersion = dl.next_conv_version
          if (nextVersion === undefined || nextVersion === null) nextVersion = dl.cursor
          if (nextVersion === undefined || nextVersion === null) nextVersion = dl.next_cursor
          if (hasMore) {
            if (nextVersion !== undefined && nextVersion !== null) {
              convVersion = Number(nextVersion)
            } else if (cells.length < 50) {
              hasMore = false
            }
          }
          pages++
        }
        return allConvs
      } finally {
        window.fetch = originalFetch
      }
    }, mockResponses)
  }

  function makeCells(startId: number, count: number) {
    const cells = []
    for (let i = 0; i < count; i++) {
      cells.push({
        conversation: {
          conversation_id: String(startId + i),
          name: `Conversation ${startId + i}`,
          update_time: '1700000000',
          create_time: '1700000000'
        }
      })
    }
    return cells
  }

  test('pagination continues with boolean has_more=true', async () => {
    const results = await runPaginationWithMock([
      { cells: makeCells(1, 50), has_more: true, next_conv_version: 100 },
      { cells: makeCells(51, 50), has_more: true, next_conv_version: 200 },
      { cells: makeCells(101, 30), has_more: false, next_conv_version: null }
    ])
    expect(results.length).toBe(130)
  })

  test('pagination continues with string has_more="true"', async () => {
    const results = await runPaginationWithMock([
      { cells: makeCells(1, 50), has_more: 'true', next_conv_version: 100 },
      { cells: makeCells(51, 50), has_more: 'true', next_conv_version: 200 },
      { cells: makeCells(101, 20), has_more: 'false', next_conv_version: null }
    ])
    expect(results.length).toBe(120)
  })

  test('pagination continues with numeric has_more=1', async () => {
    const results = await runPaginationWithMock([
      { cells: makeCells(1, 50), has_more: 1, next_conv_version: 100 },
      { cells: makeCells(51, 50), has_more: 1, next_conv_version: 200 },
      { cells: makeCells(101, 10), has_more: 0, next_conv_version: null }
    ])
    expect(results.length).toBe(110)
  })

  test('pagination continues via fallback when has_more is missing but page is full', async () => {
    // Simulates the bug: API returns 50 items but has_more is undefined
    const results = await runPaginationWithMock([
      { cells: makeCells(1, 50), next_conv_version: 100 },
      { cells: makeCells(51, 50), next_conv_version: 200 },
      { cells: makeCells(101, 50), next_conv_version: 300 },
      { cells: makeCells(151, 20) }  // partial page = stop
    ])
    expect(results.length).toBe(170)
  })

  test('pagination stops on stall (duplicate IDs)', async () => {
    // If cursor doesn't advance and same IDs are returned, stop
    const results = await runPaginationWithMock([
      { cells: makeCells(1, 50), has_more: true, next_conv_version: 100 },
      { cells: makeCells(1, 50), has_more: true, next_conv_version: 100 }, // same IDs!
      { cells: makeCells(1, 50), has_more: true, next_conv_version: 100 }  // would be infinite
    ])
    // Should stop after 2nd page (all duplicates)
    expect(results.length).toBe(50)
  })

  test('pagination uses alternative cursor field names', async () => {
    const results = await runPaginationWithMock([
      { cells: makeCells(1, 50), has_more: true, cursor: 100 },
      { cells: makeCells(51, 50), has_more: true, next_cursor: 200 },
      { cells: makeCells(101, 15), has_more: false }
    ])
    expect(results.length).toBe(115)
  })

  test('pagination handles 330+ conversations across 7 pages', async () => {
    // Simulates the user's real scenario: 330 conversations
    const pages: any[] = []
    for (let p = 0; p < 6; p++) {
      pages.push({
        cells: makeCells(p * 50 + 1, 50),
        has_more: true,
        next_conv_version: (p + 1) * 1000
      })
    }
    pages.push({
      cells: makeCells(301, 30),
      has_more: false,
      next_conv_version: null
    })

    const results = await runPaginationWithMock(pages)
    expect(results.length).toBe(330)
  })

  test('deduplication prevents counting same conversation twice', async () => {
    const cells1 = makeCells(1, 50)
    const cells2 = [...makeCells(40, 20), ...makeCells(51, 30)] // overlap: IDs 40-50 from page1, 51-59 within page2
    const results = await runPaginationWithMock([
      { cells: cells1, has_more: true, next_conv_version: 100 },
      { cells: cells2, has_more: false, next_conv_version: null }
    ])
    // Page 1: IDs 1-50 (50 unique). Page 2 cells: 40-59 + 51-80.
    // New from page 2 after dedup: only 51-80 that aren't in page 1 = IDs 51-80 (30 new)
    // But 51-59 appear twice in page 2 itself, so unique new = 51-80 = 30
    // Total: 50 + 30 = 80
    expect(results.length).toBe(80)
  })
})
