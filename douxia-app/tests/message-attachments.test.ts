import { describe, it, expect } from 'vitest'
import { JSDOM } from 'jsdom'
import {
  resolveAttachmentType,
  classifyAttachmentSource,
  localAttachmentUrl,
  isRenderableAttachment,
  parseByteRange,
  collectAttachmentsFromMessageContent,
  collectAttachmentsFromDom
} from '../src/shared/message-attachments'

/**
 * TODO-001 unit tests: attachment classification (link vs local) and
 * extraction from API payloads and DOM message nodes.
 */

describe('resolveAttachmentType', () => {
  it('detects media by URL extension (case-insensitive)', () => {
    expect(resolveAttachmentType('https://cdn.example.com/a/b/photo.PNG')).toBe('image')
    expect(resolveAttachmentType('https://cdn.example.com/a/b/photo.jpeg')).toBe('image')
    expect(resolveAttachmentType('https://cdn.example.com/v/movie.mp4')).toBe('video')
    expect(resolveAttachmentType('https://cdn.example.com/v/clip.webm')).toBe('video')
  })

  it('prefers an explicit hint (blob URLs carry no extension)', () => {
    expect(resolveAttachmentType('blob:https://www.doubao.com/1234-5678', 'image')).toBe('image')
    expect(resolveAttachmentType('blob:https://www.doubao.com/1234-5678', 'video')).toBe('video')
    expect(resolveAttachmentType('https://cdn.example.com/raw', 'image/png')).toBe('image')
  })

  it('reads the mime type of a data URI', () => {
    expect(resolveAttachmentType('data:image/webp;base64,AAAA')).toBe('image')
    expect(resolveAttachmentType('data:video/mp4;base64,AAAA')).toBe('video')
    expect(resolveAttachmentType('data:text/plain;base64,aGVsbG8=')).toBeNull()
  })

  it('rejects non-media URLs', () => {
    expect(resolveAttachmentType('https://example.com/page')).toBeNull()
    expect(resolveAttachmentType('https://cdn.example.com/logo.svg')).toBeNull()
    expect(resolveAttachmentType('https://cdn.example.com/doc.pdf')).toBeNull()
  })
})

describe('classifyAttachmentSource', () => {
  it('data URIs are imported locally (bytes are inline)', () => {
    expect(classifyAttachmentSource('data:image/png;base64,iVBORw0KGgo=')).toBe('local')
    expect(classifyAttachmentSource('data:video/mp4;base64,AAAA')).toBe('local')
  })

  it('blob URLs stay links (page-bound, main process cannot fetch them)', () => {
    expect(classifyAttachmentSource('blob:https://www.doubao.com/uuid')).toBe('link')
  })

  it('http(s) URLs are imported locally, with download fallback to link', () => {
    expect(classifyAttachmentSource('https://cdn.example.com/a.png')).toBe('local')
    expect(classifyAttachmentSource('http://cdn.example.com/a.png')).toBe('local')
  })

  it('ignores everything else', () => {
    expect(classifyAttachmentSource('/relative/a.png')).toBeNull()
    expect(classifyAttachmentSource('about:blank')).toBeNull()
    expect(classifyAttachmentSource('chrome-extension://x/a.png')).toBeNull()
  })
})

describe('localAttachmentUrl', () => {
  it('builds a douxia-media URL from an absolute path (posix)', () => {
    expect(localAttachmentUrl('/Users/me/Library/Application Support/douxia/attachments/ab12.png')).toBe(
      'douxia-media://attachments/ab12.png'
    )
  })

  it('builds a douxia-media URL from an absolute path (windows)', () => {
    expect(localAttachmentUrl('C:\\Users\\me\\AppData\\Roaming\\douxia\\attachments\\ab12.mp4')).toBe(
      'douxia-media://attachments/ab12.mp4'
    )
  })
})

describe('isRenderableAttachment', () => {
  it('renders local attachments only when their file was imported', () => {
    expect(isRenderableAttachment({ source: 'local', local_path: '/a/b.png', url: 'https://x/a.png' })).toBe(true)
    expect(isRenderableAttachment({ source: 'local', local_path: null, url: 'https://x/a.png' })).toBe(false)
    expect(isRenderableAttachment({ source: 'local', url: 'https://x/a.png' })).toBe(false)
  })

  it('renders link attachments only from a loadable URL', () => {
    expect(isRenderableAttachment({ source: 'link', url: 'https://cdn.example.com/a.png' })).toBe(true)
    expect(isRenderableAttachment({ source: 'link', url: 'http://cdn.example.com/a.png' })).toBe(true)
    expect(isRenderableAttachment({ source: 'link', url: 'data:image/png;base64,AAAA' })).toBe(true)
    // blob: dies with the page that created it — never renderable (row kept)
    expect(isRenderableAttachment({ source: 'link', url: 'blob:https://www.doubao.com/uuid' })).toBe(false)
    expect(isRenderableAttachment({ source: 'link', url: null })).toBe(false)
  })
})

describe('parseByteRange', () => {
  it('parses bounded, open-ended and suffix ranges', () => {
    expect(parseByteRange('bytes=0-9', 100)).toEqual({ start: 0, end: 9 })
    expect(parseByteRange('bytes=10-', 100)).toEqual({ start: 10, end: 99 })
    expect(parseByteRange('bytes=-20', 100)).toEqual({ start: 80, end: 99 })
  })

  it('clamps an end beyond the file and a suffix larger than the file', () => {
    expect(parseByteRange('bytes=0-9999', 100)).toEqual({ start: 0, end: 99 })
    expect(parseByteRange('bytes=-500', 100)).toEqual({ start: 0, end: 99 })
  })

  it('rejects unsupported or unsatisfiable ranges (caller falls back to 200)', () => {
    expect(parseByteRange('bytes=100-', 100)).toBeNull()
    expect(parseByteRange('bytes=50-10', 100)).toBeNull()
    expect(parseByteRange('bytes=-0', 100)).toBeNull()
    expect(parseByteRange('items=0-9', 100)).toBeNull()
    expect(parseByteRange('nonsense', 100)).toBeNull()
  })
})

describe('collectAttachmentsFromMessageContent', () => {
  it('collects URLs under media keys', () => {
    const found = collectAttachmentsFromMessageContent({
      text: '看看这些',
      attachments: ['https://cdn.example.com/a.png', 'https://cdn.example.com/b.mp4']
    })
    expect(found).toHaveLength(2)
    expect(found[0]).toMatchObject({ type: 'image', source: 'local' })
    expect(found[1]).toMatchObject({ type: 'video', source: 'local' })
  })

  it('collects typed attachment objects nested under arbitrary keys (multimodal content array)', () => {
    const found = collectAttachmentsFromMessageContent({
      content: [
        { type: 'text', text: 'describe this' },
        { type: 'image', url: 'https://cdn.example.com/pic.jpg' }
      ]
    })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ url: 'https://cdn.example.com/pic.jpg', type: 'image', source: 'local' })
  })

  it('keeps blob attachments as links, preserving the URL', () => {
    const found = collectAttachmentsFromMessageContent({
      attachments: [{ type: 'image', url: 'blob:https://www.doubao.com/aaaa-bbbb' }]
    })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ type: 'image', source: 'link' })
    expect(found[0].url).toBe('blob:https://www.doubao.com/aaaa-bbbb')
  })

  it('never collects a URL that already appears in the message text (would render twice)', () => {
    const url = 'https://cdn.example.com/inline.png'
    const found = collectAttachmentsFromMessageContent(
      { text: `see ${url}`, attachments: [url] },
      `see ${url}`
    )
    expect(found).toHaveLength(0)
  })

  it('ignores plain text fields and non-media URLs', () => {
    expect(collectAttachmentsFromMessageContent({ content: 'https://example.com/page' })).toHaveLength(0)
    expect(collectAttachmentsFromMessageContent({ url: 'https://example.com/share/xyz' })).toHaveLength(0)
    expect(collectAttachmentsFromMessageContent({ avatar: 'https://cdn.example.com/avatar.png' })).toHaveLength(0)
  })

  it('does not touch the text key', () => {
    expect(
      collectAttachmentsFromMessageContent({ text: 'https://cdn.example.com/pic.png' })
    ).toHaveLength(0)
  })

  it('finds attachments nested a few levels deep, dedupes, and caps the walk', () => {
    const found = collectAttachmentsFromMessageContent({
      a: { b: { attachments: ['https://cdn.example.com/d.png', 'https://cdn.example.com/d.png'] } }
    })
    expect(found).toHaveLength(1)

    const deep: any = { payload: {} }
    let cursor = deep.payload
    for (let i = 0; i < 10; i++) {
      cursor.next = {}
      cursor = cursor.next
    }
    cursor.attachments = ['https://cdn.example.com/deep.png']
    expect(collectAttachmentsFromMessageContent(deep)).toHaveLength(0)
  })

  it('accepts data URIs under media keys', () => {
    const found = collectAttachmentsFromMessageContent({ images: ['data:image/png;base64,iVBORw0KGgo='] })
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ type: 'image', source: 'local' })
  })
})

describe('collectAttachmentsFromDom', () => {
  const doc = (html: string) => new JSDOM(`<div id="msg">${html}</div>`).window.document

  it('collects <img> and <video> with type hints from the tag', () => {
    const root = doc(
      'hello <img src="https://cdn.example.com/pic.png"><video src="https://cdn.example.com/v.mp4"></video>'
    ).getElementById('msg')!
    const found = collectAttachmentsFromDom(root, 'hello')
    expect(found).toHaveLength(2)
    expect(found[0]).toMatchObject({ type: 'image', source: 'local' })
    expect(found[1]).toMatchObject({ type: 'video', source: 'local' })
  })

  it('falls back to a <video> child <source>', () => {
    const root = doc('<video><source src="https://cdn.example.com/v.webm"></video>').getElementById('msg')!
    const found = collectAttachmentsFromDom(root, '')
    expect(found).toHaveLength(1)
    expect(found[0]).toMatchObject({ type: 'video', url: 'https://cdn.example.com/v.webm' })
  })

  it('keeps text-only messages untouched (image link inside content is not re-collected)', () => {
    const url = 'https://cdn.example.com/inline.png'
    const root = doc(`look <img src="${url}">`).getElementById('msg')!
    expect(collectAttachmentsFromDom(root, `look ![](${url})`)).toHaveLength(0)
  })

  it('skips decoration (emoji/icon/avatar/sticker/logo)', () => {
    const root = doc(
      '<img class="emoji" src="https://cdn.example.com/e.png">' +
        '<img id="icon-1" src="https://cdn.example.com/i.png">' +
        '<img class="user-avatar" src="https://cdn.example.com/a.png">' +
        '<img src="https://cdn.example.com/real.png">'
    ).getElementById('msg')!
    const found = collectAttachmentsFromDom(root, '')
    expect(found).toHaveLength(1)
    expect(found[0].url).toBe('https://cdn.example.com/real.png')
  })

  it('skips tiny inline data URIs (emoji) but keeps large ones', () => {
    const root = doc(
      '<img src="data:image/gif;base64,R0lGODlhAQABAAAAACw=">' +
        `<img src="data:image/png;base64,${'A'.repeat(600)}">`
    ).getElementById('msg')!
    const found = collectAttachmentsFromDom(root, '')
    expect(found).toHaveLength(1)
    expect(found[0].source).toBe('local')
  })

  it('skips SVG (icons) — not an importable attachment type', () => {
    const root = doc('<img src="https://cdn.example.com/logo.svg">').getElementById('msg')!
    expect(collectAttachmentsFromDom(root, '')).toHaveLength(0)
  })

  it('collects an image-only message (no text)', () => {
    const root = doc('<img src="https://cdn.example.com/solo.jpeg">').getElementById('msg')!
    const found = collectAttachmentsFromDom(root, '')
    expect(found).toHaveLength(1)
    expect(found[0].type).toBe('image')
  })

  it('keeps blob URLs as links', () => {
    const root = doc('<img src="blob:https://yuanbao.tencent.com/uuid">').getElementById('msg')!
    const found = collectAttachmentsFromDom(root, '')
    expect(found).toHaveLength(1)
    expect(found[0].source).toBe('link')
  })
})
