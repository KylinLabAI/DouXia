import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { mkdtempSync, readFileSync, rmSync, existsSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const { settings, conversations, callAiMock, savedNotes } = vi.hoisted(() => {
  const settings: Record<string, string | null> = {}
  const conversations: Record<string, any> = {}
  const callAiMock = vi.fn()
  const savedNotes: any[] = []
  return { settings, conversations, callAiMock, savedNotes }
})
vi.mock('../src/main/database', () => ({
  getSetting: (key: string) => (key in settings ? settings[key] : null),
  getConversation: (id: string) => conversations[id] ?? null,
  createGeneratedNote: (data: any) => {
    const row = { id: savedNotes.length + 1, created_at: '2026-01-01 00:00:00', ...data }
    savedNotes.push(row)
    return row
  }
}))
vi.mock('../src/main/ai-engine', () => ({ callAi: callAiMock }))
vi.mock('../src/shared/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  clog: vi.fn()
}))

import { generateNote } from '../src/main/notes/generate'
import { buildSystemPrompt, USER_TASK_INSTRUCTION } from '../src/main/notes/skill'

const manifestContent = (relPath = 'note.md') =>
  JSON.stringify({
    title: '测试笔记',
    topic_slug: 'web-security',
    files: [{ rel_path: relPath, content: '# 测试笔记\n\n正文' }]
  })

const tmpDirs: string[] = []

describe('generateNote', () => {
  let outDir: string

  beforeEach(() => {
    Object.keys(settings).forEach((k) => delete settings[k])
    Object.keys(conversations).forEach((k) => delete conversations[k])
    savedNotes.length = 0
    callAiMock.mockReset()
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

  it('treats a multi-file manifest as invalid (Phase 1 is single-doc) and falls back', async () => {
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

  it('throws FORMAT_UNSUPPORTED for brief/folder formats', async () => {
    await expect(generateNote({ conversationIds: ['c1'], format: 'brief' })).rejects.toThrow(
      'FORMAT_UNSUPPORTED'
    )
    await expect(generateNote({ conversationIds: ['c1'], format: 'folder' })).rejects.toThrow(
      'FORMAT_UNSUPPORTED'
    )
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
})

describe('buildSystemPrompt embeds the skill and the JSON contract', () => {
  it('contains skill markers, the single-doc template and the contract', () => {
    const prompt = buildSystemPrompt()
    expect(prompt).toContain('Create Knowledge Doc')
    expect(prompt).toContain('Single Doc Format')
    expect(prompt).toContain('输出契约')
    expect(prompt).toContain('"rel_path"')
  })
})
