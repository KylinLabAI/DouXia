import { describe, it, expect } from 'vitest'
import { normalizeConversationTitle } from '../src/shared/title'

/**
 * Regression tests for doubao import title duplication:
 * doubao sidebar items sometimes render the conversation name several times
 * inside one anchor, so the scraped textContent is the title concatenated N
 * times (e.g. "DeepSeek API Support List" x3). normalizeConversationTitle()
 * must collapse such titles back to the single base string.
 */
describe('normalizeConversationTitle', () => {
  it('collapses a tripled title to the single base', () => {
    expect(normalizeConversationTitle(
      'DeepSeek API Support ListDeepSeek API Support ListDeepSeek API Support List'
    )).toBe('DeepSeek API Support List')
  })

  it('collapses a tripled non-space title to the single base', () => {
    expect(normalizeConversationTitle(
      'Config Codex to use DeepSeekConfig Codex to use DeepSeekConfig Codex to use DeepSeek'
    )).toBe('Config Codex to use DeepSeek')
  })

  it('collapses a doubled title to the single base', () => {
    expect(normalizeConversationTitle('FAQFAQ')).toBe('FAQ')
  })

  it('leaves space-separated repetitions unchanged (legitimate title)', () => {
    expect(normalizeConversationTitle('AI助手 AI助手 AI助手')).toBe('AI助手 AI助手 AI助手')
  })

  it('leaves partial repetitions unchanged (not a pure repetition)', () => {
    expect(normalizeConversationTitle('DeepSeek API Support ListDeepSeek')).toBe('DeepSeek API Support ListDeepSeek')
  })

  it('leaves normal titles unchanged', () => {
    expect(normalizeConversationTitle('AI算子解释')).toBe('AI算子解释')
    expect(normalizeConversationTitle('2026年APP开发市场方向')).toBe('2026年APP开发市场方向')
    expect(normalizeConversationTitle('DeepSeek API Support List')).toBe('DeepSeek API Support List')
    expect(normalizeConversationTitle('豆包')).toBe('豆包')
  })

  it('leaves short repeated strings unchanged (ambiguous)', () => {
    // Base length below the collapse threshold must not be touched.
    expect(normalizeConversationTitle('哈哈哈')).toBe('哈哈哈')
    expect(normalizeConversationTitle('OKOK')).toBe('OKOK')
  })

  it('leaves homogeneous char-run titles unchanged (legitimate)', () => {
    // "哈哈哈哈哈哈" is a plausible doubao auto-title (first user message);
    // its base is a single repeated char, so it must NOT collapse.
    expect(normalizeConversationTitle('哈哈哈哈哈哈')).toBe('哈哈哈哈哈哈')
    expect(normalizeConversationTitle('嘿嘿嘿嘿嘿')).toBe('嘿嘿嘿嘿嘿')
  })

  it('collapses repetition of a non-homogeneous short base', () => {
    // Repetitions of a multi-char base are scrape artifacts even when short.
    expect(normalizeConversationTitle('ABCABC')).toBe('ABC')
    expect(normalizeConversationTitle('ABCABCABC')).toBe('ABC')
  })

  it('leaves 2-char-base repetitions unchanged (below floor)', () => {
    expect(normalizeConversationTitle('ABAB')).toBe('ABAB')
    expect(normalizeConversationTitle('OKOKOK')).toBe('OKOKOK')
  })

  it('handles empty input', () => {
    expect(normalizeConversationTitle('')).toBe('')
    expect(normalizeConversationTitle('   ')).toBe('')
  })
})