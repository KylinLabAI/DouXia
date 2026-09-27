// @vitest-environment jsdom
import { describe, it, expect, beforeEach } from 'vitest'
import { folderRowName, isPlausibleGroupName, rowOwnText, visibleRowLabel } from '../src/shared/doubao-group-name'

/**
 * Regression tests for TODO-005: doubao renders a folder row's label three
 * times — one visible copy plus two `visibility: hidden` measurement clones —
 * so the row's `textContent` is the name repeated 3x
 * ("Daily-ToolDaily-ToolDaily-Tool"), and an expanded folder additionally
 * carries chrome text such as「展开更多对话」. Both used to be stored verbatim
 * in `conversations.group_name`.
 *
 * The extraction must read only the FIRST VISIBLE label, and the guard must
 * reject whatever still looks like an artifact.
 */

/** Build a folder row the way doubao renders it: label + hidden clones. */
function makeFolderRow(opts: {
  name: string
  hiddenCopies?: number
  hiddenFirst?: boolean
  ariaHidden?: boolean
  expanded?: boolean
  chrome?: string
  labelSuffix?: string
}): HTMLElement {
  const copies = opts.hiddenCopies ?? 2
  const hiddenAttr = opts.ariaHidden ? ' aria-hidden="true"' : ' style="visibility: hidden"'
  const label = `<span class="block whitespace-nowrap">${opts.name}${opts.labelSuffix ?? ''}</span>`
  const clones = Array.from({ length: copies }, () => `<span${hiddenAttr}>${opts.name}</span>`).join('')
  const body = opts.hiddenFirst ? clones + label : label + clones
  const children = opts.expanded
    ? `<div><a href="/chat/1234567890">a conversation title</a></div>`
    : ''
  const chrome = opts.chrome ? `<button>${opts.chrome}</button>` : ''
  const host = document.createElement('div')
  host.innerHTML =
    `<section data-project-id="p1" aria-expanded="${opts.expanded ? 'true' : 'false'}">` +
    `<div>${body}</div>${children}${chrome}</section>`
  return host.firstElementChild as HTMLElement
}

describe('doubao folder name extraction', () => {
  beforeEach(() => {
    document.body.innerHTML = ''
  })

  it('returns the plain name when doubao renders hidden measurement clones', () => {
    const row = makeFolderRow({ name: 'Daily-Tool' })
    // Evidence that the old subtree-textContent approach was broken:
    expect((row.textContent || '').trim()).toBe('Daily-ToolDaily-ToolDaily-Tool')
    expect(folderRowName(row)).toBe('Daily-Tool')
  })

  it('returns the plain name for a Chinese folder', () => {
    const row = makeFolderRow({ name: '财经' })
    expect((row.textContent || '').trim()).toBe('财经财经财经')
    expect(folderRowName(row)).toBe('财经')
  })

  it('ignores the chrome button of an expanded folder', () => {
    const row = makeFolderRow({ name: 'Tool', expanded: true, chrome: '展开更多对话' })
    expect((row.textContent || '').trim()).toBe('ToolToolToola conversation title展开更多对话')
    expect(folderRowName(row)).toBe('Tool')
  })

  it('ignores the conversation links of an expanded folder', () => {
    const row = makeFolderRow({ name: 'AI-Agent', expanded: true })
    expect(folderRowName(row)).toBe('AI-Agent')
  })

  it('finds the visible copy when the hidden clones come first', () => {
    const row = makeFolderRow({ name: 'IndieDev-Project', hiddenFirst: true })
    expect(folderRowName(row)).toBe('IndieDev-Project')
  })

  it('skips aria-hidden clones', () => {
    const row = makeFolderRow({ name: 'IndieDev-Project', ariaHidden: true })
    expect(folderRowName(row)).toBe('IndieDev-Project')
  })

  it('strips a trailing item count from the label', () => {
    const row = makeFolderRow({ name: 'Daily-Tool', labelSuffix: ' 3' })
    expect(folderRowName(row)).toBe('Daily-Tool')
  })

  it('returns empty when the row renders no visible label', () => {
    const host = document.createElement('div')
    host.innerHTML = '<section><span style="visibility: hidden">Daily-Tool</span></section>'
    expect(visibleRowLabel(host.firstElementChild as HTMLElement)).toBe('')
  })

  it('returns empty when the only text is a conversation link', () => {
    const host = document.createElement('div')
    host.innerHTML = '<section><a href="/chat/1234567890">a conversation title</a></section>'
    expect(visibleRowLabel(host.firstElementChild as HTMLElement)).toBe('')
  })

  it('keeps the folder-row selection text unchanged (rowOwnText)', () => {
    // folderAncestorOf decides WHICH element is the folder by this text — it
    // must keep seeing the row as before the fix, otherwise a row without a
    // visible label would walk up to the container and merge every folder.
    const row = makeFolderRow({ name: 'Daily-Tool', expanded: true })
    expect(rowOwnText(row)).toBe('Daily-ToolDaily-ToolDaily-Tool')
  })

  it('red-first on the reported real-world shapes', () => {
    // The exact corrupted values found in the userData DB (TODO-005).
    for (const [name, chrome] of [
      ['Daily-Tool', undefined],
      ['财经', undefined],
      ['IndieDev-Project', undefined],
      ['Tool', '展开更多对话'],
      ['AI-Agent', '展开更多对话']
    ] as [string, string | undefined][]) {
      const row = makeFolderRow({ name, expanded: !!chrome, chrome })
      expect(isPlausibleGroupName(folderRowName(row))).toBe(true)
    }
  })
})

describe('isPlausibleGroupName guard', () => {
  it('accepts clean folder names', () => {
    expect(isPlausibleGroupName('Daily-Tool')).toBe(true)
    expect(isPlausibleGroupName('财经')).toBe(true)
    expect(isPlausibleGroupName('IndieDev-Project')).toBe(true)
    expect(isPlausibleGroupName('生活健康其它')).toBe(true)
  })

  it('rejects a name repeated back-to-back', () => {
    expect(isPlausibleGroupName('Daily-ToolDaily-ToolDaily-Tool')).toBe(false)
    expect(isPlausibleGroupName('财经财经财经')).toBe(false)
    expect(isPlausibleGroupName('AI-BasicAI-Basic')).toBe(false)
  })

  it('rejects a name polluted with sidebar chrome', () => {
    expect(isPlausibleGroupName('AI-BasicAI-BasicAI-Basic展开更多对话')).toBe(false)
    expect(isPlausibleGroupName('生活健康其它生活健康其它生活健康其它展开更多对话')).toBe(false)
    expect(isPlausibleGroupName('加载更多')).toBe(false)
  })

  it('rejects empty, numeric and date-header names', () => {
    expect(isPlausibleGroupName('')).toBe(false)
    expect(isPlausibleGroupName('   ')).toBe(false)
    expect(isPlausibleGroupName('3')).toBe(false)
    expect(isPlausibleGroupName('今天')).toBe(false)
    expect(isPlausibleGroupName('30天内')).toBe(false)
  })

  it('rejects a merged container name with an interior count', () => {
    expect(isPlausibleGroupName('Daily-Tool 3 IndieDev-Project')).toBe(false)
  })
})
