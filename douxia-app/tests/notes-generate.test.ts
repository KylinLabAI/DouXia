import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import {
  mkdirSync,
  mkdtempSync,
  readFileSync,
  readdirSync,
  rmSync,
  statSync,
  existsSync,
  writeFileSync
} from 'fs'
import { join, sep } from 'path'
import { tmpdir } from 'os'

const { settings, conversations, callAiMock, savedNotes, createGeneratedNoteMock, updateGeneratedNoteMock } =
  vi.hoisted(() => {
    const settings: Record<string, string | null> = {}
    const conversations: Record<string, any> = {}
    const callAiMock = vi.fn()
    const savedNotes: any[] = []
    const createGeneratedNoteMock = vi.fn((data: any) => {
      const row = { id: savedNotes.length + 1, created_at: '2026-01-01 00:00:00', ...data }
      savedNotes.push(row)
      return row
    })
    const updateGeneratedNoteMock = vi.fn((id: number, data: any) => ({
      id,
      created_at: '2026-01-01 00:00:00',
      ...data
    }))
    return { settings, conversations, callAiMock, savedNotes, createGeneratedNoteMock, updateGeneratedNoteMock }
  })
vi.mock('../src/main/database', () => ({
  getSetting: (key: string) => (key in settings ? settings[key] : null),
  getConversation: (id: string) => conversations[id] ?? null,
  createGeneratedNote: createGeneratedNoteMock,
  updateGeneratedNote: updateGeneratedNoteMock
}))
vi.mock('../src/main/ai-engine', () => ({ callAi: callAiMock }))
vi.mock('../src/shared/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  clog: vi.fn()
}))

import { generateNote, previewNote } from '../src/main/notes/generate'
import { buildSystemPrompt, USER_TASK_INSTRUCTION } from '../src/main/notes/skill'

const manifestContent = (relPath = 'note.md') =>
  JSON.stringify({
    title: '测试笔记',
    topic_slug: 'web-security',
    files: [{ rel_path: relPath, content: '# 测试笔记\n\n正文' }]
  })

// Plan §4.2 folder shape: README index + numbered documents, no bottom nav
// (the app appends it deterministically).
const folderManifestContent = () =>
  JSON.stringify({
    format: 'folder',
    title: '主题合集',
    topic_slug: 'folder-topic',
    files: [
      { rel_path: 'README.md', content: '# 主题合集\n\n阅读路径索引' },
      { rel_path: '01-overview.md', content: '# Overview\n\n总览正文' },
      { rel_path: '02-deep-dive.md', content: '# Deep Dive\n\n深入正文' }
    ]
  })

const tmpDirs: string[] = []
let outDir: string

beforeEach(() => {
  Object.keys(settings).forEach((k) => delete settings[k])
  Object.keys(conversations).forEach((k) => delete conversations[k])
  savedNotes.length = 0
  callAiMock.mockReset()
  createGeneratedNoteMock.mockClear()
  updateGeneratedNoteMock.mockClear()
  outDir = mkdtempSync(join(tmpdir(), 'douxia-notes-test-'))
  tmpDirs.push(outDir)
  settings['note_local_folder'] = outDir
  conversations['c1'] = {
    id: 'c1',
    title: '测试对话',
    messages: [
      { role: 'user', content: '问题一', seq_order: 0 },
      { role: 'assistant', content: '回答一', seq_order: 1 }
    ]
  }
})

afterAll(() => {
  for (const d of tmpDirs) rmSync(d, { recursive: true, force: true })
})

describe('generateNote', () => {
  it('writes the AI-produced markdown file into the note folder', async () => {
    callAiMock.mockResolvedValue({ content: manifestContent() })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.written).toHaveLength(1)
    expect(result.format).toBe('single')
    expect(existsSync(result.written[0])).toBe(true)
    expect(readFileSync(result.written[0], 'utf-8')).toContain('# 测试笔记')
    // user prompt carries the merged reference text (plan §2.3) + the §4.2 task instruction
    const userPrompt = callAiMock.mock.calls[0][1] as string
    expect(userPrompt).toContain('## 对话: 测试对话')
    expect(userPrompt).toContain('问: 问题一')
    expect(userPrompt.endsWith(USER_TASK_INSTRUCTION)).toBe(true)
  })

  it('writes into a topic subdir when note_subdir_by_topic is true', async () => {
    settings['note_subdir_by_topic'] = 'true'
    callAiMock.mockResolvedValue({ content: manifestContent() })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.written[0]).toBe(join(outDir, 'web-security', 'note.md'))
    expect(existsSync(result.written[0])).toBe(true)
  })

  // TODO-006 §3: regenerate must write in place. The model returns a different
  // slug than last time here — without the pinned subdir the files would land in
  // a second directory and the recorded ones would be orphaned.
  it('writes into the pinned subdir (overrideSubdir) instead of the recomputed slug', async () => {
    settings['note_subdir_by_topic'] = 'true'
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        title: '测试笔记',
        topic_slug: 'new-slug',
        files: [{ rel_path: 'note.md', content: '# 测试笔记' }]
      })
    })

    const result = await generateNote({ conversationIds: ['c1'], overrideSubdir: 'old-slug' })

    expect(result.written[0]).toBe(join(outDir, 'old-slug', 'note.md'))
    expect(existsSync(join(outDir, 'new-slug'))).toBe(false)
    // The record keeps pointing at the folder root, so rel_paths stay relative to it.
    expect(savedNotes[0].relPaths).toEqual(['old-slug/note.md'])
    expect(savedNotes[0].localFolder).toBe(outDir)
  })

  it('keeps the raw fallback inside the pinned subdir too', async () => {
    settings['note_subdir_by_topic'] = 'true'
    callAiMock.mockResolvedValue({ content: '这次不是 JSON' })

    const result = await generateNote({ conversationIds: ['c1'], overrideSubdir: 'old-slug' })

    expect(result.written[0]).toMatch(/_raw\.md$/)
    expect(result.written[0].startsWith(join(outDir, 'old-slug') + sep)).toBe(true)
  })

  // TODO-013: 重新生成必须原地覆写原文件 —— 模型这轮改了文件名，也不能在旁边
  // 另存一个新文件、让记录里的旧文件变成无主孤本。
  it('overwrites the pinned file in place when the model renamed it (TODO-013)', async () => {
    settings['note_subdir_by_topic'] = 'true'
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        title: '测试笔记',
        topic_slug: 'new-slug',
        files: [{ rel_path: 'renamed-note.md', content: '# 新内容' }]
      })
    })

    const result = await generateNote({
      conversationIds: ['c1'],
      overrideSubdir: 'old-slug',
      overrideRelPaths: ['old-slug/note.md'],
      recordId: 7
    })

    const original = join(outDir, 'old-slug', 'note.md')
    expect(result.written).toEqual([original])
    expect(readFileSync(original, 'utf-8')).toContain('# 新内容')
    expect(existsSync(join(outDir, 'old-slug', 'renamed-note.md'))).toBe(false)
    expect(existsSync(join(outDir, 'new-slug'))).toBe(false)
    // The record still points at the original file name.
    expect(updateGeneratedNoteMock.mock.calls[0][1].relPaths).toEqual(['old-slug/note.md'])
  })

  it('keeps the folder file set when every file was renamed (TODO-013)', async () => {
    settings['note_subdir_by_topic'] = 'false'
    writeFileSync(join(outDir, 'README.md'), '# 旧主题合集', 'utf-8')
    writeFileSync(join(outDir, '01-a.md'), '# 旧一', 'utf-8')
    writeFileSync(join(outDir, '02-b.md'), '# 旧二', 'utf-8')
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        format: 'folder',
        title: '主题合集',
        topic_slug: 'x',
        files: [
          { rel_path: 'README.md', content: '# 新主题合集' },
          { rel_path: '01-x.md', content: '# 新一' },
          { rel_path: '02-y.md', content: '# 新二' }
        ]
      })
    })

    const result = await generateNote({
      conversationIds: ['c1'],
      format: 'folder',
      overrideRelPaths: ['README.md', '01-a.md', '02-b.md'],
      recordId: 1
    })

    expect(readdirSync(outDir).sort()).toEqual(['01-a.md', '02-b.md', 'README.md'])
    expect(readFileSync(join(outDir, 'README.md'), 'utf-8')).toContain('# 新主题合集')
    expect(readFileSync(join(outDir, '01-a.md'), 'utf-8')).toContain('# 新一')
    expect(readFileSync(join(outDir, '02-b.md'), 'utf-8')).toContain('# 新二')
    expect(result.written).toHaveLength(3)
    expect(result.errors).toEqual([])
  })

  it('deletes only the stale recorded file when the model returns fewer (TODO-013)', async () => {
    settings['note_subdir_by_topic'] = 'false'
    writeFileSync(join(outDir, 'README.md'), '# 旧主题合集', 'utf-8')
    writeFileSync(join(outDir, '01-a.md'), '# 旧一', 'utf-8')
    writeFileSync(join(outDir, '02-b.md'), '# 旧二', 'utf-8')
    writeFileSync(join(outDir, 'unrelated.md'), '# 无关文件', 'utf-8')
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        format: 'folder',
        title: '主题合集',
        topic_slug: 'x',
        files: [
          { rel_path: 'README.md', content: '# 新主题合集' },
          { rel_path: '01-a.md', content: '# 新一' }
        ]
      })
    })

    const result = await generateNote({
      conversationIds: ['c1'],
      format: 'folder',
      overrideRelPaths: ['README.md', '01-a.md', '02-b.md'],
      recordId: 1
    })

    // The unpaired recorded file goes away; everything else stays put.
    expect(readdirSync(outDir).sort()).toEqual(['01-a.md', 'README.md', 'unrelated.md'])
    expect(existsSync(join(outDir, '02-b.md'))).toBe(false)
    expect(readFileSync(join(outDir, 'unrelated.md'), 'utf-8')).toContain('# 无关文件')
    expect(result.written).toHaveLength(2)
  })

  it('keeps the old file when a pinned overwrite fails (TODO-013)', async () => {
    // 回归评审发现的丢数据路径：被分配到的旧文件哪怕这次写失败，也必须留在盘上。
    // 否则它的旧内容会随记录改指新名而彻底丢失 —— 比修之前更糟。
    // 用「同名路径已被目录占用」制造真实的写失败（跨平台，比 chmod 只读更稳，
    // win32 上只读文件往往仍可写）。被分配到的旧文件必须原封不动地留着。
    settings['note_subdir_by_topic'] = 'false'
    mkdirSync(join(outDir, 'note.md'), { recursive: true })
    try {
      callAiMock.mockResolvedValue({ content: manifestContent('renamed.md') })

      const result = await generateNote({
        conversationIds: ['c1'],
        overrideRelPaths: ['note.md'],
        recordId: 1
      })

      expect(result.written).toHaveLength(0)
      expect(result.errors.some((e) => e.startsWith('WRITE_FAILED'))).toBe(true)
      // 目录原封不动地留着（清理不会递归删目录），且新名字没有落盘。
      expect(statSync(join(outDir, 'note.md')).isDirectory()).toBe(true)
      expect(existsSync(join(outDir, 'renamed.md'))).toBe(false)
    } finally {
      rmSync(join(outDir, 'note.md'), { recursive: true, force: true })
    }
  })

  it('deletes nothing when the run wrote no file (TODO-013)', async () => {
    settings['note_subdir_by_topic'] = 'false'
    writeFileSync(join(outDir, 'note.md'), '# 旧内容', 'utf-8')
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        title: 't',
        topic_slug: 'x',
        files: [{ rel_path: '../evil.md', content: 'bad' }]
      })
    })

    const result = await generateNote({
      conversationIds: ['c1'],
      overrideRelPaths: ['note.md'],
      recordId: 1
    })

    expect(result.written).toHaveLength(0)
    // 宁可留下旧文件，不可丢数据。
    expect(readFileSync(join(outDir, 'note.md'), 'utf-8')).toContain('# 旧内容')
  })

  it('ignores pinned rel_paths that escape the note folder (TODO-013)', async () => {
    settings['note_subdir_by_topic'] = 'false'
    callAiMock.mockResolvedValue({ content: manifestContent() })

    const result = await generateNote({
      conversationIds: ['c1'],
      overrideRelPaths: ['../evil.md', ''],
      recordId: 1
    })

    expect(result.written).toEqual([join(outDir, 'note.md')])
    expect(existsSync(join(outDir, '..', 'evil.md'))).toBe(false)
  })

  it('does not touch a pinned file outside the pinned subdir (TODO-013)', async () => {
    settings['note_subdir_by_topic'] = 'true'
    writeFileSync(join(outDir, 'README.md'), '# 孤立文件', 'utf-8')
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        format: 'folder',
        title: '主题合集',
        topic_slug: 'x',
        files: [
          { rel_path: 'README.md', content: '# 新主题合集' },
          { rel_path: '01-x.md', content: '# 新一' }
        ]
      })
    })

    const result = await generateNote({
      conversationIds: ['c1'],
      format: 'folder',
      overrideSubdir: 'topic-a',
      overrideRelPaths: ['topic-a/README.md', 'README.md'],
      recordId: 1
    })

    // Only the file under the pinned subdir is overwritten …
    expect(readFileSync(join(outDir, 'topic-a', 'README.md'), 'utf-8')).toContain('# 新主题合集')
    // … the one outside it is left alone.
    expect(readFileSync(join(outDir, 'README.md'), 'utf-8')).toContain('# 孤立文件')
    expect(result.written).toHaveLength(2)
  })

  it('overwrites the pinned file instead of writing a _raw.md on the fallback path (TODO-013)', async () => {
    settings['note_subdir_by_topic'] = 'true'
    callAiMock.mockResolvedValue({ content: '这次不是 JSON' })

    const result = await generateNote({
      conversationIds: ['c1'],
      overrideSubdir: 'old-slug',
      overrideRelPaths: ['old-slug/note.md'],
      recordId: 7
    })

    expect(result.written).toEqual([join(outDir, 'old-slug', 'note.md')])
    expect(readdirSync(join(outDir, 'old-slug'))).toEqual(['note.md'])
    expect(readFileSync(result.written[0], 'utf-8')).toContain('不是 JSON')
    expect(result.errors).toContain('AI_JSON_PARSE_FALLBACK')
  })

  it('rejects rel_path traversal', async () => {
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        title: 't',
        topic_slug: 'x',
        files: [{ rel_path: '../evil.md', content: 'bad' }]
      })
    })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.written).toHaveLength(0)
    expect(result.errors).toContain('INVALID_REL_PATH: ../evil.md')
    expect(existsSync(join(outDir, 'evil.md'))).toBe(false)
  })

  it('rejects absolute rel_path', async () => {
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        title: 't',
        topic_slug: 'x',
        files: [{ rel_path: '/tmp/absolute.md', content: 'bad' }]
      })
    })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.written).toHaveLength(0)
    expect(result.errors).toContain('INVALID_REL_PATH: /tmp/absolute.md')
    expect(existsSync('/tmp/absolute.md')).toBe(false)
  })

  it('treats a multi-file manifest without a declared format as single-doc and falls back', async () => {
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        title: 't',
        topic_slug: 'x',
        files: [
          { rel_path: 'a.md', content: 'a' },
          { rel_path: 'b.md', content: 'b' }
        ]
      })
    })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.written).toHaveLength(1)
    expect(result.errors).toContain('AI_JSON_PARSE_FALLBACK')
    expect(existsSync(join(outDir, 'a.md'))).toBe(false)
  })

  it('falls back to the AI raw output when JSON is invalid (after retry)', async () => {
    callAiMock.mockResolvedValue({ content: '这不是 JSON，但内容接近笔记' })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(callAiMock).toHaveBeenCalledTimes(2)
    expect(result.written).toHaveLength(1)
    expect(result.written[0]).toMatch(/_raw\.md$/)
    // Plan §2 失败兜底: keep the AI's raw prose, not the merged transcript.
    expect(readFileSync(result.written[0], 'utf-8')).toContain('不是 JSON')
    expect(result.errors).toContain('AI_JSON_PARSE_FALLBACK')
  })

  it('falls back to the merged transcript when the AI returns nothing usable', async () => {
    callAiMock.mockResolvedValue({ content: '' })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.written).toHaveLength(1)
    expect(readFileSync(result.written[0], 'utf-8')).toContain('## 对话: 测试对话')
    expect(result.errors).toContain('AI_JSON_PARSE_FALLBACK')
  })

  it('retries once and succeeds when the second AI answer is valid JSON', async () => {
    callAiMock
      .mockResolvedValueOnce({ content: 'garbage' })
      .mockResolvedValueOnce({ content: manifestContent() })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(callAiMock).toHaveBeenCalledTimes(2)
    expect(result.written).toHaveLength(1)
    expect(result.errors).not.toContain('AI_JSON_PARSE_FALLBACK')
  })

  it('throws NOTE_FOLDER_NOT_SET when no folder configured', async () => {
    delete settings['note_local_folder']
    await expect(generateNote({ conversationIds: ['c1'] })).rejects.toThrow('NOTE_FOLDER_NOT_SET')
    expect(callAiMock).not.toHaveBeenCalled()
  })

  it('throws CONVERSATION_NOT_FOUND when no conversation exists', async () => {
    await expect(generateNote({ conversationIds: ['ghost'] })).rejects.toThrow(
      'CONVERSATION_NOT_FOUND'
    )
  })

  it('throws FORMAT_UNSUPPORTED for an unknown format', async () => {
    await expect(
      generateNote({ conversationIds: ['c1'], format: 'markdown' as never })
    ).rejects.toThrow('FORMAT_UNSUPPORTED')
    expect(callAiMock).not.toHaveBeenCalled()
  })

  it('records missing conversations as errors but still generates', async () => {
    callAiMock.mockResolvedValue({ content: manifestContent() })

    const result = await generateNote({ conversationIds: ['c1', 'ghost'] })

    expect(result.written).toHaveLength(1)
    expect(result.errors).toContain('CONVERSATION_NOT_FOUND: ghost')
  })

  it('appends .md when the manifest rel_path lacks the extension', async () => {
    settings['note_subdir_by_topic'] = 'false'
    callAiMock.mockResolvedValue({ content: manifestContent('note') })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.written[0]).toBe(join(outDir, 'note.md'))
  })

  it('generates a brief note as a single markdown file', async () => {
    settings['note_subdir_by_topic'] = 'false'
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        format: 'brief',
        title: '简报笔记',
        topic_slug: 'brief-topic',
        files: [{ rel_path: 'brief.md', content: '# 简报笔记\n\n要点' }]
      })
    })

    const result = await generateNote({ conversationIds: ['c1'], format: 'brief' })

    expect(result.format).toBe('brief')
    expect(result.written).toEqual([join(outDir, 'brief.md')])
    expect(result.errors).toEqual([])
  })

  it('writes a folder guide with README, numbered docs and bottom navigation', async () => {
    settings['note_subdir_by_topic'] = 'false'
    callAiMock.mockResolvedValue({ content: folderManifestContent() })

    const result = await generateNote({ conversationIds: ['c1'], format: 'folder' })

    expect(result.format).toBe('folder')
    expect(result.written).toHaveLength(3)

    const readme = readFileSync(join(outDir, 'README.md'), 'utf-8')
    const first = readFileSync(join(outDir, '01-overview.md'), 'utf-8')
    const last = readFileSync(join(outDir, '02-deep-dive.md'), 'utf-8')

    // README carries the reading path, never the navigation block.
    expect(readme).toContain('# 主题合集')
    expect(readme).not.toContain('|:---|---:|')
    // First numbered doc links back to README and forward to the next doc.
    expect(first).toContain('| [← Back to README](README.md) | [Next: Deep Dive →](02-deep-dive.md) |')
    expect(first.trimEnd().endsWith('|:---|---:|')).toBe(true)
    // Last numbered doc links back to README.
    expect(last).toContain('| [← Previous: Overview](01-overview.md) | [Back to README →](README.md) |')
  })

  it('lets the auto shape follow the model-declared folder format', async () => {
    settings['note_subdir_by_topic'] = 'false'
    callAiMock.mockResolvedValue({ content: folderManifestContent() })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.format).toBe('folder')
    expect(result.written).toHaveLength(3)
    expect(existsSync(join(outDir, '01-overview.md'))).toBe(true)
  })

  it('rejects a folder manifest that is missing README.md and falls back', async () => {
    callAiMock.mockResolvedValue({
      content: JSON.stringify({
        format: 'folder',
        title: 't',
        topic_slug: 'x',
        files: [{ rel_path: '01-only.md', content: '# Only' }]
      })
    })

    const result = await generateNote({ conversationIds: ['c1'], format: 'folder' })

    expect(result.errors).toContain('AI_JSON_PARSE_FALLBACK')
    expect(existsSync(join(outDir, '01-only.md'))).toBe(false)
  })

  it('persists a generated_notes record with files and sources (Phase 3)', async () => {
    settings['note_subdir_by_topic'] = 'true'
    callAiMock.mockResolvedValue({ content: manifestContent() })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.noteId).toBe(1)
    expect(savedNotes).toHaveLength(1)
    const record = savedNotes[0]
    expect(record.title).toBe('测试笔记')
    expect(record.localFolder).toBe(outDir)
    expect(record.relPaths).toEqual(['web-security/note.md'])
    expect(record.sourceConversationIds).toEqual(['c1'])
    expect(record.contentHash).toMatch(/^[0-9a-f]{16}$/)
  })

  it('regenerate (recordId) updates the row in place without inserting a duplicate', async () => {
    callAiMock.mockResolvedValue({ content: manifestContent() })

    const result = await generateNote({ conversationIds: ['c1'], recordId: 7 })

    expect(result.noteId).toBe(7)
    expect(updateGeneratedNoteMock).toHaveBeenCalledTimes(1)
    expect(updateGeneratedNoteMock).toHaveBeenCalledWith(
      7,
      expect.objectContaining({ title: '测试笔记', sourceConversationIds: ['c1'] })
    )
    expect(createGeneratedNoteMock).not.toHaveBeenCalled()
    expect(savedNotes).toHaveLength(0)
  })

  it('falls back to inserting when the row was deleted mid-regenerate', async () => {
    callAiMock.mockResolvedValue({ content: manifestContent() })
    updateGeneratedNoteMock.mockReturnValueOnce(null)

    const result = await generateNote({ conversationIds: ['c1'], recordId: 7 })

    expect(updateGeneratedNoteMock).toHaveBeenCalledTimes(1)
    expect(createGeneratedNoteMock).toHaveBeenCalledTimes(1)
    expect(result.noteId).toBe(1)
    expect(savedNotes).toHaveLength(1)
  })

  it('still records the fallback raw note so the run shows up in the history', async () => {
    callAiMock.mockResolvedValue({ content: '不是 JSON，但内容接近笔记' })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(savedNotes).toHaveLength(1)
    expect(savedNotes[0].relPaths).toHaveLength(1)
    expect(result.noteId).toBe(1)
  })

  it('writes into overrideFolder instead of note_local_folder (CLI --out)', async () => {
    const override = mkdtempSync(join(tmpdir(), 'douxia-notes-out-'))
    tmpDirs.push(override)
    settings['note_subdir_by_topic'] = 'false'
    callAiMock.mockResolvedValue({ content: manifestContent() })

    const result = await generateNote({ conversationIds: ['c1'], overrideFolder: override })

    expect(result.written[0]).toBe(join(override, 'note.md'))
    expect(savedNotes[0].localFolder).toBe(override)
    expect(existsSync(result.written[0])).toBe(true)
  })

  it('skips the git step when auto push is off (default)', async () => {
    callAiMock.mockResolvedValue({ content: manifestContent() })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.git?.skipped).toBe(true)
    expect(result.git?.reason).toBe('AUTO_PUSH_DISABLED')
    expect(result.errors).not.toContain('AI_JSON_PARSE_FALLBACK')
  })

  it('reports GIT_NOT_A_REPO without discarding the written note', async () => {
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = 'https://example.invalid/notes.git'
    callAiMock.mockResolvedValue({ content: manifestContent() })

    const result = await generateNote({ conversationIds: ['c1'] })

    expect(result.written).toHaveLength(1)
    expect(result.git?.error).toContain('GIT_NOT_A_REPO')
    expect(result.errors).toContain('GIT_NOT_A_REPO')
  })

  it('streams merge → ai → write → git progress events with ids and labels (§12.4)', async () => {
    callAiMock.mockResolvedValue({ content: manifestContent() })
    const events: { phase: string; ids: string[]; done: number; total: number; label: string }[] = []

    const result = await generateNote({
      conversationIds: ['c1'],
      onProgress: (e) => events.push(e)
    })

    const phases = events.map((e) => e.phase)
    for (const p of ['merge', 'ai', 'write', 'git']) {
      expect(phases).toContain(p)
    }
    // Phases never run backwards (merge → ai → write → git).
    const order: Record<string, number> = { merge: 0, ai: 1, write: 2, git: 3 }
    for (let i = 1; i < phases.length; i++) {
      expect(order[phases[i]]).toBeGreaterThanOrEqual(order[phases[i - 1]])
    }
    // Every event carries the requested ids (renderer keys its state on them)…
    expect(events.every((e) => e.ids.includes('c1'))).toBe(true)
    // …a human-readable label and a coherent done/total ratio.
    expect(events.every((e) => e.label.length > 0)).toBe(true)
    expect(events.every((e) => e.total > 0 && e.done <= e.total)).toBe(true)
    // The settle result now reports which conversations actually existed.
    expect(result.conversationIds).toEqual(['c1'])
  })
})

describe('previewNote (plan §6 notes:preview)', () => {
  it('returns the manifest without touching disk and without needing a folder', async () => {
    delete settings['note_local_folder']
    callAiMock.mockResolvedValue({ content: manifestContent() })

    const result = await previewNote({ conversationIds: ['c1'], format: 'single' })

    expect(result.format).toBe('single')
    expect(result.json?.files.map((f) => f.rel_path)).toEqual(['note.md'])
    expect(result.json?.files[0].content).toContain('# 测试笔记')
    expect(readdirSync(outDir)).toEqual([])
  })

  it('applies bottom navigation to a folder preview', async () => {
    callAiMock.mockResolvedValue({ content: folderManifestContent() })

    const result = await previewNote({ conversationIds: ['c1'], format: 'folder' })

    expect(result.format).toBe('folder')
    const byPath = Object.fromEntries(result.json!.files.map((f) => [f.rel_path, f.content]))
    expect(byPath['01-overview.md']).toContain('|:---|---:|')
    expect(byPath['README.md']).not.toContain('|:---|---:|')
    expect(readdirSync(outDir)).toEqual([])
  })

  it('reports a parse fallback instead of writing raw output', async () => {
    callAiMock.mockResolvedValue({ content: '不是 JSON' })

    const result = await previewNote({ conversationIds: ['c1'] })

    expect(result.json).toBeNull()
    expect(result.errors).toContain('AI_JSON_PARSE_FALLBACK')
    expect(readdirSync(outDir)).toEqual([])
  })
})

describe('buildSystemPrompt embeds the skill and the JSON contract', () => {
  it('contains skill markers, the format references and the contract', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('Create Knowledge Doc')
    expect(prompt).toContain('Single Doc Format')
    expect(prompt).toContain('输出契约')
    expect(prompt).toContain('"rel_path"')
    // auto folds all three format references into one round (plan §4.3)
    expect(prompt).toContain('## Folder Naming')
    expect(prompt).toContain('## Depth Rules')
  })

  it('loads only the requested format reference for an explicit shape', () => {
    const folder = buildSystemPrompt('folder')
    expect(folder).toContain('## Folder Naming')
    expect(folder).not.toContain('## Depth Rules')
    expect(folder).toContain('bottom_nav_required')

    const brief = buildSystemPrompt('brief')
    expect(brief).toContain('## Depth Rules')
    expect(brief).not.toContain('## Folder Naming')
  })
})
