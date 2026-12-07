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
  buildDoubaoProjectGroupResult,
  extractDoubaoProjectId,
  inspectDoubaoGroupDomReadiness,
  mergeDoubaoGroupCaptureResults,
  parseDoubaoProjectListPage,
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

describe('TODO-041 plain-import project names', () => {
  const projectListResponse = {
    status_code: 0,
    downlink_body: {
      list_projects_downlink_body: {
        projects: [
          { project_id: 'project-a', name: '文学', status: 1 },
          { project_id: 'project-b', name: 'IndieDev', status: 1 },
          { project_id: 'project-hidden', name: 'Hidden', status: 0 },
          { project_id: 'project-empty', name: '', status: 1 },
        ],
        has_more: false,
        next_cursor: '',
      },
    },
  }

  it('parses only active named projects from the cmd 4605 response', () => {
    expect(parseDoubaoProjectListPage(projectListResponse)).toEqual({
      projects: [
        { id: 'project-a', name: '文学' },
        { id: 'project-b', name: 'IndieDev' },
      ],
      hasMore: false,
      nextCursor: null,
    })
  })

  it('accepts Doubao has_more/cursor variants instead of truncating after page one', () => {
    expect(parseDoubaoProjectListPage({
      status_code: '0',
      downlink_body: {
        list_projects_downlink_body: {
          projects: [{ project_id: 42, name: 'Variant', status: '1' }],
          has_more: 'true',
          nextCursor: 7,
        },
      },
    })).toEqual({
      projects: [{ id: '42', name: 'Variant' }],
      hasMore: true,
      nextCursor: '7',
    })
    expect(parseDoubaoProjectListPage({
      downlink_body: {
        list_projects_downlink_body: { projects: [], has_more: 1, cursor: 'next-page' },
      },
    })).toEqual({ projects: [], hasMore: true, nextCursor: 'next-page' })
  })

  it('keeps paginating when a full project page omits has_more', () => {
    const parsed = parseDoubaoProjectListPage({
      downlink_body: {
        list_projects_downlink_body: {
          projects: Array.from({ length: 100 }, (_, i) => ({
            project_id: `project-${i}`, name: `Project ${i}`, status: i === 0 ? 0 : 1,
          })),
          next_cursor: 'page-2',
        },
      },
    })
    expect(parsed.hasMore).toBe(true)
    expect(parsed.nextCursor).toBe('page-2')
    expect(parsed.projects).toHaveLength(99)
  })

  it('maps recent_conv project ids to real names without any DOM scrape', () => {
    const conversations = cells.map((cell: any) => ({
      id: cell.conversation.conversation_id,
      projectId: extractDoubaoProjectId(cell.conversation),
    }))
    const result = buildDoubaoProjectGroupResult(
      parseDoubaoProjectListPage(projectListResponse).projects,
      conversations
    )
    expect(result).toEqual({
      status: 'ok',
      reason: null,
      groups: [
        { name: '文学', ids: ['71000000000000001'] },
        { name: 'IndieDev', ids: ['71000000000000002'] },
      ],
    })
  })

  it('merges API names first and lets the DOM scrape fill only gaps', () => {
    const apiResult = buildDoubaoProjectGroupResult(
      [{ id: 'project-a', name: '文学' }],
      [{ id: '71000000000000001', projectId: 'project-a' }]
    )
    const domResult = {
      status: 'ok' as const,
      reason: null,
      groups: [
        { name: 'Stale-Dom-Name', ids: ['71000000000000001'] },
        { name: 'DOM-Only', ids: ['71000000000000002'] },
      ],
    }
    expect(mergeDoubaoGroupCaptureResults(apiResult, domResult)).toEqual({
      status: 'ok',
      reason: null,
      groups: [
        { name: '文学', ids: ['71000000000000001'] },
        { name: 'DOM-Only', ids: ['71000000000000002'] },
      ],
    })
  })

  it('keeps the DOM failure reason when the API list is unavailable', () => {
    const result = mergeDoubaoGroupCaptureResults(
      { status: 'unavailable', reason: 'NO_PROJECT_SECTION', groups: [] },
      { status: 'unavailable', reason: 'DOM_NOT_READY', groups: [] }
    )
    expect(result).toMatchObject({ status: 'unavailable', reason: 'DOM_NOT_READY' })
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
