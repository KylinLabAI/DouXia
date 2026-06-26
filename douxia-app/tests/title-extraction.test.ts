import { describe, it, expect } from 'vitest'

/**
 * These tests verify the title extraction logic used in preload/doubao-capture.ts.
 * We test the pure logic here since preload runs in a browser context.
 */

// Replicate the title filter logic from extractTitle()
function filterTitle(docTitle: string): string | null {
  const genericTitles = ['豆包', '豆包 -', 'doubao', 'loading']
  const isGeneric = genericTitles.some((g) => docTitle.toLowerCase().startsWith(g.toLowerCase()))
  if (docTitle && !isGeneric) {
    return docTitle.replace(/\s*[-–—|]\s*豆包.*$/, '').trim()
  }
  return null // means "use sidebar title" or "未命名对话"
}

// Replicate the sidebar link ID extraction
function extractIdFromHref(href: string): string | null {
  const match = href.match(/\/chat\/(\d+)/)
  return match ? match[1] : null
}

describe('title filtering', () => {
  it('rejects generic doubao page titles', () => {
    expect(filterTitle('豆包')).toBeNull()
    expect(filterTitle('豆包 - 字节跳动旗下 AI 智能助手')).toBeNull()
    expect(filterTitle('Doubao - AI Assistant')).toBeNull()
    expect(filterTitle('Loading...')).toBeNull()
  })

  it('accepts real conversation titles', () => {
    expect(filterTitle('AI算子解释')).toBe('AI算子解释')
    expect(filterTitle('2026年APP开发市场方向')).toBe('2026年APP开发市场方向')
    expect(filterTitle('Claude Code 缓存失效解决方案')).toBe('Claude Code 缓存失效解决方案')
  })

  it('strips doubao suffix from conversation titles', () => {
    expect(filterTitle('AI算子解释 - 豆包')).toBe('AI算子解释')
    expect(filterTitle('My Topic — 豆包AI')).toBe('My Topic')
    expect(filterTitle('Test | 豆包助手')).toBe('Test')
  })

  it('preserves titles without doubao suffix', () => {
    expect(filterTitle('50岁减肚子脂肪运动建议')).toBe('50岁减肚子脂肪运动建议')
    expect(filterTitle('OBS设置MP4虚拟摄像头及音频')).toBe('OBS设置MP4虚拟摄像头及音频')
  })
})

describe('sidebar link ID extraction', () => {
  it('extracts numeric IDs from chat URLs', () => {
    expect(extractIdFromHref('/chat/38427802713865730')).toBe('38427802713865730')
    expect(extractIdFromHref('/chat/12345')).toBe('12345')
  })

  it('rejects non-numeric paths', () => {
    expect(extractIdFromHref('/chat/create-image')).toBeNull()
    expect(extractIdFromHref('/chat/thread')).toBeNull()
    expect(extractIdFromHref('/settings')).toBeNull()
    expect(extractIdFromHref('/chat/')).toBeNull()
  })

  it('handles full URLs', () => {
    expect(extractIdFromHref('https://www.doubao.com/chat/38427802713865730')).toBe('38427802713865730')
  })
})
