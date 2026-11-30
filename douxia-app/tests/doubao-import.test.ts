// @vitest-environment jsdom
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import {
  extractTitleAndCreateTime,
  extractMessageText,
  normalizeConversationTitle,
  resolveImportTitle,
  expandAllSidebarSections,
  scrapeProjectGroups,
  MAX_SIDEBAR_EXPAND_CLICKS,
} from '../src/shared/doubao-import'
import * as L from '../src/shared/logger'

vi.mock('../src/shared/logger', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/logger')>()
  return { ...actual, clog: vi.fn(), clogWarn: vi.fn() }
})

interface FixtureConv {
  id: string
  description: string
  messages: any[]
}

const fixtures: FixtureConv[] = JSON.parse(
  readFileSync(join(__dirname, 'fixtures', 'doubao-conv.json'), 'utf-8')
).conversations

const byId = (id: string) => fixtures.find((f) => f.id === id)!

describe('extractTitleAndCreateTime (replays recorded Doubao API responses offline)', () => {
  it('picks the first user message as the title for a normal conversation', () => {
    const { title, created } = extractTitleAndCreateTime(byId('conv-normal').messages)
    expect(title).toBe('帮我写一个快速排序')
    expect(created).toBe('1787000060')
  })

  it('skips a raw JSON config blob and uses the next real user message', () => {
    const { title, created } = extractTitleAndCreateTime(byId('conv-json-blob').messages)
    expect(title).toBe('上面是我的 hook 配置，请帮我改一下路径')
    expect(created).toBe('1787100120')
  })

  it('uses tts_content when present', () => {
    const { title } = extractTitleAndCreateTime(byId('conv-tts').messages)
    expect(title).toBe('用一句话解释量子纠缠')
  })

  it('reads text from a content object (multimodal message)', () => {
    const { title } = extractTitleAndCreateTime(byId('conv-multimodal').messages)
    expect(title).toBe('这张图里有什么？')
  })

  it('falls back to the first available text when there is no user message', () => {
    const { title } = extractTitleAndCreateTime(byId('conv-only-assistant').messages)
    expect(title).toBe('系统欢迎语')
  })

  it('returns empty strings for an empty message list', () => {
    const { title, created } = extractTitleAndCreateTime([])
    expect(title).toBe('')
    expect(created).toBe('')
  })
})

describe('extractMessageText', () => {
  it('collapses newlines/control chars into a single clean line', () => {
    const t = extractMessageText({ user_type: 1, content: 'line1\n\n\tline2   spaced', create_time: 1 })
    expect(t).toBe('line1 line2 spaced')
  })
})

describe('JSON config-blob title sanitization (the reported bug)', () => {
  it('turns a raw JSON title blob into the unnamed placeholder', () => {
    expect(normalizeConversationTitle('{"hooks":{"Stop":[]}}')).toBe('未命名对话')
    expect(normalizeConversationTitle('[{"type":"command"}]')).toBe('未命名对话')
  })

  it('recovers an explicit name/title field from a JSON title', () => {
    expect(normalizeConversationTitle('{"name":"My Hook Config","hooks":{}}')).toBe('My Hook Config')
  })
})

describe('resolveImportTitle (upsert must not keep a junk blob)', () => {
  it('overwrites a JSON-blob existing title with the unnamed fallback', () => {
    // Regression: a pre-fix import left a blob; re-import computes the fallback,
    // which must replace the blob rather than preserving it.
    expect(resolveImportTitle('" { "hooks": { "Stop": [] } }', '未命名对话')).toBe('未命名对话')
  })

  it('keeps a real existing title when the new title is the fallback', () => {
    expect(resolveImportTitle('GUI/CLI with hook support', '未命名对话')).toBe('GUI/CLI with hook support')
  })

  it('overwrites an existing fallback with a real new title', () => {
    expect(resolveImportTitle('未命名对话', 'Real conversation title')).toBe('Real conversation title')
  })

  it('overwrites an existing real title with a new real title', () => {
    expect(resolveImportTitle('Old title', 'New title')).toBe('New title')
  })
})

// ─── TODO-016: expand click bounds + group scrape time budget ───────────────
//
// Doubao renders visibility:hidden 0×0 measurement clones next to every
// folder row; the expand loop used to click them together with the real
// nodes across 11 overlapping selector groups (300ms sleep each), blowing
// the caller's 45s budget. The scrape was then aborted and silently
// returned [], so every imported conversation lost its group ("–").

describe('expandAllSidebarSections click bounds (TODO-016)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  /** jsdom has no layout: simulate a rendered element's rect (clones keep the default 0×0). */
  const visibleRect = (): DOMRect =>
    ({ x: 20, y: 0, left: 20, top: 0, right: 140, bottom: 30, width: 120, height: 30, toJSON: () => ({}) } as DOMRect)

  it('skips hidden 0×0 measurement clones instead of clicking them', async () => {
    vi.useFakeTimers()
    document.body.innerHTML =
      '<div><span aria-expanded="false">Daily-Tool</span><span aria-expanded="false" data-clone="1">Daily-Tool</span></div>'
    const spans = Array.from(document.querySelectorAll('span'))
    const real = spans[0] as HTMLElement
    const clone = spans[1] as HTMLElement
    real.getBoundingClientRect = visibleRect
    // clone keeps jsdom's default 0×0 rect — the shape doubao's hidden clone has.
    const clicked: Element[] = []
    document.body.addEventListener('click', (e) => clicked.push(e.target as Element))

    const p = expandAllSidebarSections()
    await vi.runAllTimersAsync()
    await p

    expect(clicked).toContain(real)
    // RED before the fix: the clone was clicked too (0×0 still passed the sidebar rect filter).
    expect(clicked).not.toContain(clone)
  })

  it('caps the total number of expand clicks', async () => {
    vi.useFakeTimers()
    document.body.innerHTML = `<div>${'<span aria-expanded="false"></span>'.repeat(80)}</div>`
    document.querySelectorAll('span').forEach((s) => {
      const span = s as HTMLElement
      span.getBoundingClientRect = visibleRect
    })
    let clicks = 0
    document.body.addEventListener('click', () => {
      clicks++
    })

    const p = expandAllSidebarSections()
    await vi.runAllTimersAsync()
    await p

    expect(clicks).toBeGreaterThan(0)
    // RED before the fix: all 80 candidates were clicked with no upper bound.
    expect(clicks).toBeLessThanOrEqual(MAX_SIDEBAR_EXPAND_CLICKS)
  })
})

describe('scrapeProjectGroups time budget (TODO-016)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    vi.mocked(L.clogWarn).mockClear()
  })

  it('still returns the folder mapping when the budget is exhausted', async () => {
    // Sidebar: two folders under「项目」, each with a hidden measurement clone and one conversation.
    document.body.innerHTML =
      '<div>' +
      '<span>项目</span>' +
      '<section aria-expanded="false"><div><span>Daily-Tool</span><span style="visibility: hidden">Daily-Tool</span></div><a href="/chat/11111111111">Refine AI Prompt</a></section>' +
      '<section aria-expanded="false"><div><span>财经</span><span style="visibility: hidden">财经</span></div><a href="/chat/22222222222">市场早报</a></section>' +
      '</div>'

    const groups = await scrapeProjectGroups({ budgetMs: 0 })

    // Budget exhaustion is not an abort: folders that are already visible
    // must still be returned — partial groups beat an empty result.
    expect(groups).toEqual([
      { name: 'Daily-Tool', ids: ['11111111111'] },
      { name: '财经', ids: ['22222222222'] },
    ])
    // Anchor WARN log: the next diagnosis greps for "group scrape budget".
    // RED before the fix: no budget existed, so this warning never fired.
    expect(vi.mocked(L.clogWarn)).toHaveBeenCalledWith(
      'doubao-capture',
      expect.stringContaining('group scrape budget')
    )
  })
})

describe('project section selection (TODO-031)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('uses the populated 项目 section when an empty label appears first', async () => {
    // Live probe shape: two exact 项目 labels; the first parent has no chat
    // links, the second holds the real project folder and its conversations.
    // RED before the fix: the first (empty) parent was selected and the scrape
    // returned [] without ever looking at the populated one.
    document.body.innerHTML =
      '<div>' +
      '<div id="empty-project"><span>项目</span><span> hint</span></div>' +
      '<div id="populated-project"><span>项目</span>' +
      '<section aria-expanded="false">' +
      '<div><span>Alpha-Tool</span><span style="visibility: hidden">Alpha-Tool</span></div>' +
      '<a href="/chat/33333333333">Chat in project</a>' +
      '</section></div>' +
      '</div>'

    const groups = await scrapeProjectGroups({ budgetMs: 5000 })

    expect(groups).toEqual([{ name: 'Alpha-Tool', ids: ['33333333333'] }])
  })

  it('rescans and finds the project that renders after the first pass', async () => {
    // The chat list is not always present when the scrape starts: the first
    // pass sees only an empty 项目 header and a populated section appears on
    // the (bounded) sidebar rescan. jsdom has no layout, so give the scroller
    // real scrollHeight/clientHeight values to be discovered.
    document.body.innerHTML = '<div><span>项目</span><span> hint</span></div>'
    const scroller = document.createElement('div')
    scroller.className = 'sidebar'
    Object.defineProperty(scroller, 'scrollHeight', { value: 500 })
    Object.defineProperty(scroller, 'clientHeight', { value: 100 })
    scroller.addEventListener('scroll', () => {
      if (scroller.querySelector('#late-project')) return
      const late = document.createElement('div')
      late.id = 'late-project'
      late.innerHTML =
        '<span>项目</span><section aria-expanded="false">' +
        '<div><span>Late-Folder</span><span style="visibility: hidden">Late-Folder</span></div>' +
        '<a href="/chat/44444444444">Late chat</a></section>'
      scroller.appendChild(late)
    })
    document.body.appendChild(scroller)

    const groups = await scrapeProjectGroups({ budgetMs: 5000 })

    expect(groups).toEqual([{ name: 'Late-Folder', ids: ['44444444444'] }])
  })
})

// ─── TODO-038: iterative project-folder rounds ──────────────────────────────
//
// The sidebar is virtualized and the hidden BrowserView renders only the
// folders currently in view: the 2026-11-30 capture clicked 展开更多项目 once,
// saw six of seven folders, and never rendered 文学 — so the target
// conversation's group_name stayed NULL. The scrape now expands, sweeps the
// scrollable containers and re-maps until two rounds add no new IDs.

describe('project folder coverage rounds (TODO-038)', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
    vi.mocked(L.clogWarn).mockClear()
    vi.mocked(L.clog).mockClear?.()
  })

  it('maps a hidden 文学 folder once a scroll round renders it', async () => {
    // Virtualized-sidebar shape: the 项目 section lives inside the scroller,
    // and the target folder enters the DOM only when the scroller reaches its
    // window (scrollTop >= 300).
    const scroller = document.createElement('div')
    scroller.className = 'sidebar'
    Object.defineProperty(scroller, 'scrollHeight', { value: 600 })
    Object.defineProperty(scroller, 'clientHeight', { value: 200 })
    scroller.innerHTML =
      '<div><span>项目</span>' +
      '<section aria-expanded="false"><div><span>Daily-Tool</span><span style="visibility: hidden">Daily-Tool</span></div>' +
      '<a href="/chat/11111111111">Visible chat</a></section>' +
      '</div>'
    scroller.addEventListener('scroll', () => {
      if (scroller.scrollTop < 300 || scroller.querySelector('#wenxue')) return
      const late = document.createElement('div')
      late.id = 'wenxue'
      late.innerHTML =
        '<section aria-expanded="false">' +
        '<div><span>文学</span><span style="visibility: hidden">文学</span></div>' +
        '<a href="/chat/38456215416017154">Hidden chat</a></section>'
      // Render into the 项目 section itself — the virtualized list renders
      // the folder inside the section, never outside it.
      scroller.querySelector('div')!.appendChild(late)
    })
    document.body.appendChild(scroller)

    const groups = await scrapeProjectGroups({ budgetMs: 15000 })

    // RED before the fix: the one-shot scrape never rendered 文学, so the
    // hidden conversation was mapped to nothing and its group stayed NULL.
    expect(groups).toEqual([
      { name: 'Daily-Tool', ids: ['11111111111'] },
      { name: '文学', ids: ['38456215416017154'] },
    ])
    // The sweep moved the scroller; the scrape must put it back as found.
    expect(scroller.scrollTop).toBe(0)
  }, 20000)

  it('stops after stable rounds instead of re-scraping forever', async () => {
    document.body.innerHTML =
      '<div>' +
      '<span>项目</span>' +
      '<section aria-expanded="false"><div><span>Alpha-Tool</span><span style="visibility: hidden">Alpha-Tool</span></div>' +
      '<a href="/chat/33333333333">Chat in project</a></section>' +
      '</div>'

    const groups = await scrapeProjectGroups({ budgetMs: 60000 })

    expect(groups).toEqual([{ name: 'Alpha-Tool', ids: ['33333333333'] }])
    // The round log is one line per round (contract §6.2): a static sidebar
    // must converge (map → stable → stable), not loop until the budget.
    const roundNums = vi.mocked(L.clog).mock.calls
      .map((c) => String(c[1]).match(/group scrape round (\d+)/)?.[1])
      .filter((n): n is string => !!n)
      .map(Number)
    expect(roundNums.length).toBeGreaterThan(0)
    expect(Math.max(...roundNums)).toBeLessThanOrEqual(5)
  }, 20000)
})
