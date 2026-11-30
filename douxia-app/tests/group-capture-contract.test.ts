/**
 * TODO-037 — group-capture result contract. Red-first: the shared module does
 * not exist yet, so these tests fail until the contract is implemented.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildGroupCaptureSummary,
  groupCaptureGateReason,
  planGroupMapping,
  unavailableGroupCapture,
  type GroupCaptureReason,
} from '../src/shared/group-capture'

const APP_ROOT = join(__dirname, '..')
const read = (rel: string): string => readFileSync(join(APP_ROOT, rel), 'utf8')

describe('group-capture contract (TODO-037)', () => {
  it('reports every unavailable reason with zero folders/ids', () => {
    const reasons: GroupCaptureReason[] = [
      'VIEW_NOT_READY', 'NO_PROJECT_SECTION', 'NO_CHAT_LINKS', 'TIMEOUT', 'CANCELLED',
    ]
    for (const reason of reasons) {
      const result = unavailableGroupCapture(reason)
      expect(result.status).toBe('unavailable')
      expect(buildGroupCaptureSummary(result)).toEqual({
        status: 'unavailable',
        reason,
        folders: 0,
        ids: 0,
      })
    }
  })

  it('reports ok with the captured folder/id counts and no reason', () => {
    const result = {
      groups: [
        { name: '项目 A', ids: ['c1', 'c2'] },
        { name: '项目 B', ids: ['c3'] },
      ],
      status: 'ok' as const,
      reason: null,
    }
    expect(buildGroupCaptureSummary(result)).toEqual({
      status: 'ok',
      reason: null,
      folders: 2,
      ids: 3,
    })
  })

  it('gates only on a ready view', () => {
    expect(groupCaptureGateReason('ready')).toBeNull()
    expect(groupCaptureGateReason('loading')).toBe('VIEW_NOT_READY')
    expect(groupCaptureGateReason('failed')).toBe('VIEW_NOT_READY')
  })

  it('keeps first-wins id mapping from a successful capture', () => {
    const result = {
      groups: [
        { name: 'First', ids: ['c1', 'c2'] },
        { name: 'Second', ids: ['c2', 'c3'] },
      ],
      status: 'ok' as const,
      reason: null,
    }
    expect([...planGroupMapping(result)]).toEqual([
      ['c1', 'First'],
      ['c2', 'First'],
      ['c3', 'Second'],
    ])
  })

  it('fails closed: an unavailable capture plans no mapping even if groups are attached', () => {
    const result = {
      groups: [{ name: 'Stale', ids: ['c1'] }],
      status: 'unavailable' as const,
      reason: 'VIEW_NOT_READY' as const,
    }
    expect(planGroupMapping(result).size).toBe(0)
  })
})

describe('TODO-037 import-path wiring', () => {
  const ipc = read('src/main/ipc.ts')
  const preloadCapture = read('src/preload/doubao-capture.ts')
  const preloadBridge = read('src/preload/index.ts')
  const list = read('src/renderer/src/views/ConversationList.vue')
  const zh = read('src/renderer/src/i18n/zh-CN.ts')

  it('gates the Doubao scrape on the TODO-036 view state', () => {
    expect(ipc).toContain('vendorViewStates.snapshot')
    expect(ipc).toContain("'VIEW_NOT_READY'")
    // Review round 1: an early Stop is CANCELLED, not a failed page.
    expect(ipc.match(/unavailableGroupCapture\('CANCELLED'\)/g)?.length ?? 0).toBeGreaterThanOrEqual(2)
    expect(ipc).toContain("ipcMain.handle('capture:import-all-vendor'")
    // The vendor-agnostic handler must not gain a Doubao group-capture field.
    const agenticStart = ipc.indexOf("ipcMain.handle('capture:import-all-vendor'")
    expect(ipc.slice(agenticStart)).not.toContain('groupCapture')
  })

  it('propagates the enriched group result through preload into the result contract', () => {
    expect(preloadCapture).toContain('scrapeProjectGroupsDetailed')
    expect(ipc).toContain('groupCapture')
    expect(preloadBridge).toContain('GroupCaptureSummary')
  })

  it('warns on unavailable capture without changing the import-count copy', () => {
    expect(list).toContain('groupCapture?.status')
    expect(list).toContain("conversationList.importDone'")
    expect(zh).toContain('groupCaptureUnavailable')
    expect(zh).toContain('groupCaptureViewNotReady')
    expect(zh).toContain('groupCaptureNoProjectSection')
    expect(zh).toContain('groupCaptureTimeout')
    expect(zh).toContain('groupCaptureCancelled')
  })
})
