import { describe, it, expect } from 'vitest'
import { readFileSync } from 'fs'
import { join } from 'path'
import { extractTitleAndCreateTime, extractMessageText, normalizeConversationTitle, resolveImportTitle } from '../src/shared/doubao-import'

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
