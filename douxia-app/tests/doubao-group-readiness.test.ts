// @vitest-environment jsdom
/**
 * TODO-040 — red-first regression coverage for Doubao group capture readiness
 * and group-eligible coverage. The hidden view may expose a `项目` header with
 * no rendered conversation links; that shape must be DOM_NOT_READY, never a
 * successful empty section and never NO_CHAT_LINKS.
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import {
  extractDoubaoProjectId,
  inspectDoubaoGroupDomReadiness,
  scrapeProjectGroupsDetailed,
} from '../src/shared/doubao-import'
import { evaluateGroupCoverage } from '../src/shared/group-capture'
import {
  clearPendingDoubaoGroupSync,
  clearPendingDoubaoGroupSyncIfCovered,
  getPendingDoubaoGroupSync,
  setPendingDoubaoGroupSync,
  shouldAttachDoubaoViewForRetry,
  takePendingGroupSyncAttempt,
} from '../src/main/doubao-group-sync'

vi.mock('../src/shared/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/logger')>()
  return { ...actual, clog: vi.fn(), clogWarn: vi.fn(), clogError: vi.fn() }
})

const fixture = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'doubao-recent-conv-projects.json'), 'utf8')
)
const cells = fixture.downlink_body.pull_recent_conv_chain_downlink_body.cells

const EMPTY_HEADER = '<div><span>项目</span></div>'
const FOLDER_ONLY = `
  <div><span>项目</span>
    <section aria-expanded="false"><div><span>Empty-Folder</span></div></section>
  </div>`
const POPULATED = `
  <div><span>项目</span>
    <section aria-expanded="false">
      <div><span>Alpha-Tool</span><span style="visibility: hidden">Alpha-Tool</span></div>
      <a href="/chat/72000000000000001">Chat in project</a>
    </section>
  </div>`

describe('TODO-040 API project membership', () => {
  it('reads project_reference.project_id from the captured recent_conv fixture', () => {
    expect(extractDoubaoProjectId(cells[0].conversation)).toBe('project-a')
    expect(extractDoubaoProjectId(cells[1].conversation)).toBe('project-b')
    expect(extractDoubaoProjectId(cells[2].conversation)).toBe('')
  })

  it('uses group-eligible conversations as the coverage denominator', () => {
    const coverage = evaluateGroupCoverage(['a', 'b'], ['a', 'ungrouped-but-captured'])
    expect(coverage).toEqual({
      expected: 2,
      captured: 1,
      missing: 1,
      missingSample: ['b'],
    })
  })
})

describe('TODO-040 DOM readiness probe', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('treats an empty 项目 header with no rendered rows as not ready', () => {
    document.body.innerHTML = EMPTY_HEADER
    expect(inspectDoubaoGroupDomReadiness()).toMatchObject({
      projectLabels: 1,
      chatLinks: 0,
      folderRows: 0,
      ready: false,
    })
  })

  it('treats a rendered folder row without chat links as ready for NO_CHAT_LINKS', () => {
    document.body.innerHTML = FOLDER_ONLY
    expect(inspectDoubaoGroupDomReadiness()).toMatchObject({
      folderRows: 1,
      ready: true,
    })
  })

  it('returns DOM_NOT_READY instead of falling back to an empty section', async () => {
    document.body.innerHTML = EMPTY_HEADER
    const result = await scrapeProjectGroupsDetailed({ budgetMs: 1000 })
    expect(result).toMatchObject({ status: 'unavailable', reason: 'DOM_NOT_READY' })
    expect(result.groups).toEqual([])
  })

  it('reports NO_CHAT_LINKS only after readiness is proven', async () => {
    document.body.innerHTML = FOLDER_ONLY
    const result = await scrapeProjectGroupsDetailed({ budgetMs: 0 })
    expect(result).toMatchObject({ status: 'unavailable', reason: 'NO_CHAT_LINKS' })
  })

  it('reports NO_CHAT_LINKS for a real sidebar shell that rendered no folders', async () => {
    document.body.innerHTML = EMPTY_HEADER
    const scroller = document.createElement('div')
    scroller.className = 'sidebar'
    Object.defineProperty(scroller, 'scrollHeight', { value: 500 })
    Object.defineProperty(scroller, 'clientHeight', { value: 100 })
    document.body.appendChild(scroller)
    const result = await scrapeProjectGroupsDetailed({ budgetMs: 0 })
    expect(result).toMatchObject({ status: 'unavailable', reason: 'NO_CHAT_LINKS' })
  })

  it('maps real folders once the view is rendered', async () => {
    document.body.innerHTML = POPULATED
    const result = await scrapeProjectGroupsDetailed({ budgetMs: 5000 })
    expect(result.status).toBe('ok')
    expect(result.groups).toEqual([{
      name: 'Alpha-Tool',
      ids: ['72000000000000001'],
    }])
  })
})

describe('TODO-040 pending group sync', () => {
  beforeEach(() => {
    clearPendingDoubaoGroupSync()
  })

  it('stores unique group-eligible ids and clears when a later capture covers them', () => {
    setPendingDoubaoGroupSync(['a', 'b', 'a'], 'DOM_NOT_READY')
    expect(getPendingDoubaoGroupSync()).toMatchObject({
      conversationIds: ['a', 'b'],
      attempts: 0,
      reason: 'DOM_NOT_READY',
    })
    expect(takePendingGroupSyncAttempt()?.attempts).toBe(1)
    expect(clearPendingDoubaoGroupSyncIfCovered(['a', 'b'])).toBe(true)
    expect(getPendingDoubaoGroupSync()).toBeNull()
  })

  it('caps retries at three attempts per process', () => {
    setPendingDoubaoGroupSync(['a'], 'DOM_NOT_READY')
    expect(takePendingGroupSyncAttempt()?.attempts).toBe(1)
    expect(takePendingGroupSyncAttempt()?.attempts).toBe(2)
    expect(takePendingGroupSyncAttempt()?.attempts).toBe(3)
    expect(takePendingGroupSyncAttempt()).toBeNull()
    expect(getPendingDoubaoGroupSync()).toBeNull()
  })
})

describe('hidden Doubao view attach decision', () => {
  it('retries DOM_NOT_READY whether the view is attached or hidden', () => {
    expect(shouldAttachDoubaoViewForRetry('DOM_NOT_READY', true)).toBe(true)
    expect(shouldAttachDoubaoViewForRetry('DOM_NOT_READY', false)).toBe(true)
  })

  it('retries NO_CHAT_LINKS only for a hidden view', () => {
    expect(shouldAttachDoubaoViewForRetry('NO_CHAT_LINKS', false)).toBe(true)
    expect(shouldAttachDoubaoViewForRetry('NO_CHAT_LINKS', true)).toBe(false)
  })

  it('does not attach for a successful capture or any other reason', () => {
    const otherReasons = [
      'VIEW_NOT_READY',
      'NO_PROJECT_SECTION',
      'TIMEOUT',
      'CANCELLED',
      'PARTIAL_COVERAGE',
    ] as const
    expect(shouldAttachDoubaoViewForRetry(null, false)).toBe(false)
    expect(shouldAttachDoubaoViewForRetry(null, true)).toBe(false)
    for (const reason of otherReasons) {
      expect(shouldAttachDoubaoViewForRetry(reason, false)).toBe(false)
      expect(shouldAttachDoubaoViewForRetry(reason, true)).toBe(false)
    }
  })
})
