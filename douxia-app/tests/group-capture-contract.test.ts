/**
 * TODO-037 — group-capture result contract. Red-first: the shared module does
 * not exist yet, so these tests fail until the contract is implemented.
 * TODO-038 — coverage-aware summaries: expected/captured/missing counts,
 * `partial` status with reason PARTIAL_COVERAGE, the bounded missing-ID
 * sample, and the pure warning mapping used by the conversation list.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  buildGroupCaptureSummary,
  evaluateGroupCoverage,
  groupCaptureGateReason,
  groupCaptureWarning,
  MISSING_ID_SAMPLE_LIMIT,
  planGroupMapping,
  unavailableGroupCapture,
  type GroupCaptureReason,
} from '../src/shared/group-capture'

const APP_ROOT = join(__dirname, '..')
const read = (rel: string): string => readFileSync(join(APP_ROOT, rel), 'utf8')

describe('group-capture contract (TODO-037)', () => {
  it('reports every unavailable reason with zero folders/ids and zero coverage', () => {
    const reasons: GroupCaptureReason[] = [
      'VIEW_NOT_READY', 'NO_PROJECT_SECTION', 'DOM_NOT_READY', 'NO_CHAT_LINKS', 'TIMEOUT', 'CANCELLED',
    ]
    for (const reason of reasons) {
      const result = unavailableGroupCapture(reason)
      expect(result.status).toBe('unavailable')
      expect(buildGroupCaptureSummary(result)).toEqual({
        status: 'unavailable',
        reason,
        folders: 0,
        ids: 0,
        expected: 0,
        captured: 0,
        missing: 0,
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
      expected: 0,
      captured: 0,
      missing: 0,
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

describe('TODO-038 coverage evaluation', () => {
  it('counts expected, captured and missing against the API id set', () => {
    const expected = ['a1', 'a2', 'a3']
    const captured = new Set(['a1', 'a2'])
    expect(evaluateGroupCoverage(expected, captured)).toEqual({
      expected: 3,
      captured: 2,
      missing: 1,
      missingSample: ['a3'],
    })
  })

  it('reproduces the 2026-11-30 partial capture: 135 API ids, 32 captured, 103 missing', () => {
    const expected = Array.from({ length: 135 }, (_, i) => `id${i}`)
    const captured = Array.from({ length: 32 }, (_, i) => `id${i}`)
    const coverage = evaluateGroupCoverage(expected, captured)
    expect(coverage.expected).toBe(135)
    expect(coverage.captured).toBe(32)
    expect(coverage.missing).toBe(103)
    expect(coverage.missingSample).toHaveLength(MISSING_ID_SAMPLE_LIMIT)
    expect(coverage.missingSample[0]).toBe('id32')
    expect(coverage.missingSample[19]).toBe('id51')
  })

  it('deduplicates both sides first-wins so repeated rows cannot inflate counts', () => {
    const coverage = evaluateGroupCoverage(
      ['a1', 'a1', 'a2'],
      ['a1', 'a1', 'b1']
    )
    expect(coverage).toEqual({
      expected: 2,
      captured: 1,
      missing: 1,
      missingSample: ['a2'],
    })
  })

  it('bounds the missing-id sample at 20 entries', () => {
    const coverage = evaluateGroupCoverage(
      Array.from({ length: 50 }, (_, i) => `m${i}`),
      []
    )
    expect(coverage.missing).toBe(50)
    expect(coverage.missingSample).toHaveLength(20)
    expect(MISSING_ID_SAMPLE_LIMIT).toBe(20)
  })
})

describe('TODO-038 coverage-aware summary', () => {
  const okCapture = {
    groups: [{ name: '文学', ids: ['c9'] }],
    status: 'ok' as const,
    reason: null,
  }

  it('stays ok with filled counts when the capture covers every API id', () => {
    const coverage = evaluateGroupCoverage(['c9', 'c10'], ['c9', 'c10'])
    expect(buildGroupCaptureSummary(okCapture, coverage)).toEqual({
      status: 'ok',
      reason: null,
      folders: 1,
      ids: 1,
      expected: 2,
      captured: 2,
      missing: 0,
    })
  })

  it('reports partial with PARTIAL_COVERAGE when captured ids miss API ids', () => {
    const expected = Array.from({ length: 135 }, (_, i) => `id${i}`)
    const captured = Array.from({ length: 32 }, (_, i) => `id${i}`)
    const summary = buildGroupCaptureSummary(
      {
        groups: [{ name: '项目', ids: captured }],
        status: 'ok',
        reason: null,
      },
      evaluateGroupCoverage(expected, captured)
    )
    expect(summary.status).toBe('partial')
    expect(summary.reason).toBe('PARTIAL_COVERAGE')
    expect(summary.expected).toBe(135)
    expect(summary.captured).toBe(32)
    expect(summary.missing).toBe(103)
  })

  it('keeps an unavailable capture at zero counts even when coverage is passed', () => {
    const summary = buildGroupCaptureSummary(
      unavailableGroupCapture('NO_PROJECT_SECTION'),
      evaluateGroupCoverage(['a1'], [])
    )
    expect(summary).toEqual({
      status: 'unavailable',
      reason: 'NO_PROJECT_SECTION',
      folders: 0,
      ids: 0,
      expected: 0,
      captured: 0,
      missing: 0,
    })
  })
})

describe('TODO-038 warning mapping', () => {
  it('maps a partial summary to the partial warning', () => {
    expect(
      groupCaptureWarning({
        status: 'partial',
        reason: 'PARTIAL_COVERAGE',
        folders: 6,
        ids: 32,
        expected: 135,
        captured: 32,
        missing: 103,
      })
    ).toEqual({ kind: 'partial', reason: 'PARTIAL_COVERAGE' })
  })

  it('keeps the unavailable reason-specific text path', () => {
    expect(
      groupCaptureWarning({
        status: 'unavailable',
        reason: 'TIMEOUT',
        folders: 0,
        ids: 0,
        expected: 0,
        captured: 0,
        missing: 0,
      })
    ).toEqual({ kind: 'unavailable', reason: 'TIMEOUT' })
  })

  it('warns nothing on ok and on missing summaries', () => {
    expect(groupCaptureWarning({ status: 'ok', reason: null, folders: 1, ids: 3, expected: 3, captured: 3, missing: 0 })).toEqual({ kind: 'none', reason: null })
    expect(groupCaptureWarning(null)).toEqual({ kind: 'none', reason: null })
    expect(groupCaptureWarning(undefined)).toEqual({ kind: 'none', reason: null })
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

  it('uses the Doubao project list API for plain imports and keeps the DOM fallback', () => {
    expect(ipc).toContain('/im/project/list?${DOUBAO_QUERY_STR}')
    expect(ipc).toContain('cmd: 4605')
    expect(ipc).toContain('buildDoubaoProjectGroupResult')
    expect(ipc).toContain('mergeDoubaoGroupCaptureResults')
    expect(ipc).toContain('captureDoubaoGroupsWithAttachRetry(doubaoView, mainWindow, 45000)')
    const cancelBeforeDom = ipc.indexOf('Cancelled during project list; skipping group capture')
    const domCapture = ipc.indexOf('captureDoubaoGroupsWithAttachRetry(doubaoView, mainWindow, 45000)')
    expect(cancelBeforeDom).toBeGreaterThan(-1)
    expect(cancelBeforeDom).toBeLessThan(domCapture)
  })

  it('warns on unavailable capture without changing the import-count copy', () => {
    // TODO-038: the status branch moved into the pure groupCaptureWarning
    // mapping; the unavailable reason keys are unchanged.
    expect(list).toContain('groupCaptureWarning')
    expect(list).toContain("conversationList.importDone'")
    expect(zh).toContain('groupCaptureUnavailable')
    expect(zh).toContain('groupCaptureViewNotReady')
    expect(zh).toContain('groupCaptureNoProjectSection')
    expect(zh).toContain('groupCaptureDomNotReady')
    expect(zh).toContain('groupCaptureTimeout')
    expect(zh).toContain('groupCaptureCancelled')
  })

  it('computes coverage from the API list before any write and logs counts + bounded sample (TODO-038)', () => {
    expect(ipc).toContain('evaluateGroupCoverage(')
    expect(ipc).toContain('MISSING_ID_SAMPLE_LIMIT')
    expect(ipc).toContain('[import][checkpoint] group coverage:')
    // The coverage check must run after the first-wins mapping is planned and
    // before any conversation write happens.
    const mappingAt = ipc.indexOf('planGroupMapping(groupCaptureResult)')
    const coverageAt = ipc.indexOf('evaluateGroupCoverage(')
    const writeAt = ipc.indexOf('STAGE 1 (titles-only)')
    expect(mappingAt).toBeGreaterThan(-1)
    expect(coverageAt).toBeGreaterThan(mappingAt)
    expect(writeAt).toBeGreaterThan(coverageAt)
    // Only an ok capture becomes partial — unavailable keeps zero counts.
    expect(ipc).toContain("groupCaptureResult.status === 'ok'")
  })

  it('warns on partial capture while keeping the unavailable reason text (TODO-038)', () => {
    expect(list).toContain('groupCaptureWarning')
    expect(list).toContain('groupCapturePartial')
    expect(list).toContain("warning.kind === 'unavailable'")
    expect(zh).toContain('groupCapturePartial')
    expect(read('src/renderer/src/i18n/en.ts')).toContain('groupCapturePartial')
    expect(read('src/renderer/src/i18n/en.ts')).toContain('groupCaptureDomNotReady')
    expect(preloadBridge).toContain("'partial'")
    expect(preloadBridge).toContain('expected: number')
  })
})
