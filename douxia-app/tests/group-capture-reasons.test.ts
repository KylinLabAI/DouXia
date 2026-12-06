// @vitest-environment jsdom
/**
 * TODO-037 — behavioural coverage for the reasons produced by the Doubao
 *「项目」scrape itself (regression review round 1 finding #2).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import {
  abortGroupScrape,
  scrapeProjectGroupsDetailed,
} from '../src/shared/doubao-import'

vi.mock('../src/shared/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/logger')>()
  return { ...actual, clog: vi.fn(), clogWarn: vi.fn(), clogError: vi.fn() }
})

const POPULATED = `
  <div id="populated-project"><span>项目</span>
    <section aria-expanded="false">
      <div><span>Alpha-Tool</span><span style="visibility: hidden">Alpha-Tool</span></div>
      <a href="/chat/33333333333">Chat in project</a>
    </section>
  </div>`

describe('scrapeProjectGroupsDetailed reasons (TODO-037)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('reports NO_PROJECT_SECTION when no 项目 header exists', async () => {
    const result = await scrapeProjectGroupsDetailed({ budgetMs: 1000 })
    expect(result).toMatchObject({ status: 'unavailable', reason: 'NO_PROJECT_SECTION' })
    expect(result.groups).toEqual([])
  })

  it('reports DOM_NOT_READY when the section is an empty 项目 header', async () => {
    document.body.innerHTML = '<div><span>项目</span></div>'
    const result = await scrapeProjectGroupsDetailed({ budgetMs: 1000 })
    expect(result).toMatchObject({ status: 'unavailable', reason: 'DOM_NOT_READY' })
  })

  it('reports NO_CHAT_LINKS when a rendered section holds no conversations', async () => {
    document.body.innerHTML = '<div><span>项目</span><section aria-expanded="false"><div><span>Empty-Folder</span></div></section></div>'
    const result = await scrapeProjectGroupsDetailed({ budgetMs: 0 })
    expect(result).toMatchObject({ status: 'unavailable', reason: 'NO_CHAT_LINKS' })
  })

  it('reports CANCELLED when Stop aborted the scrape', async () => {
    document.body.innerHTML = POPULATED
    const pending = scrapeProjectGroupsDetailed({ budgetMs: 1000 })
    // The scrape resets its abort flag at entry, so Stop must arrive afterwards.
    setTimeout(() => abortGroupScrape(), 0)
    const result = await pending
    expect(result).toMatchObject({ status: 'unavailable', reason: 'CANCELLED' })
  })

  it('reports TIMEOUT when the budget runs out before a folder can be mapped', async () => {
    // A chat link directly under the section has no folder ancestor, so the
    // budget expiry is the reason no group value can be written.
    document.body.innerHTML = '<div><span>项目</span><a href="/chat/44444444444">chat</a></div>'
    const result = await scrapeProjectGroupsDetailed({ budgetMs: 0 })
    expect(result).toMatchObject({ status: 'unavailable', reason: 'TIMEOUT' })
  })

  it('reports ok with real folders when the populated section is present', async () => {
    document.body.innerHTML = POPULATED
    const result = await scrapeProjectGroupsDetailed({ budgetMs: 5000 })
    expect(result.status).toBe('ok')
    expect(result.reason).toBeNull()
    expect(result.groups).toEqual([{ name: 'Alpha-Tool', ids: ['33333333333'] }])
  })
})
