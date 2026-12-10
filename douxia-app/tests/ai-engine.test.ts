import { describe, it, expect, vi, beforeEach } from 'vitest'

// TODO-044: callAi runs through the ZhiXia agent runner on the active profile.
// Unit tests mock the profile layer and the runner boundary; the subprocess
// contracts themselves are covered by tests/zhixia.test.ts with a stand-in
// binary, and the IPC envelope mapping is covered by the ipc runner.
const { store } = vi.hoisted(() => {
  const store: Record<string, string | null> = {}
  return { store }
})

vi.mock('../src/main/database', () => ({
  getSetting: (key: string) => (key in store ? store[key] : null),
  setSetting: (key: string, value: string) => {
    store[key] = value
  },
  deleteSetting: (key: string) => {
    delete store[key]
  },
  getPrompt: () => null
}))

const { runAgentTurnMock, ensureMigratedMock, getActiveProfileMock, ZhixiaError } = vi.hoisted(() => {
  const runAgentTurnMock = vi.fn()
  const ensureMigratedMock = vi.fn()
  const getActiveProfileMock = vi.fn()
  // Shape-compatible stand-in for the real class (instanceof checks in callAi).
  class ZhixiaError extends Error {
    kind: string
    retryable: boolean
    constructor(kind: string, message: string, retryable = false) {
      super(message)
      this.name = 'ZhixiaError'
      this.kind = kind
      this.retryable = retryable
    }
  }
  return { runAgentTurnMock, ensureMigratedMock, getActiveProfileMock, ZhixiaError }
})

vi.mock('../src/main/zhixia', () => ({ runAgentTurn: runAgentTurnMock, ZhixiaError }))

vi.mock('../src/main/ai-profiles', () => ({
  ensureAiProfilesMigrated: ensureMigratedMock,
  getActiveProfile: getActiveProfileMock,
  BUILTIN_AGENT: 'zhixia'
}))

vi.mock('../src/shared/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  detail: vi.fn(),
  trace: vi.fn(),
  log: vi.fn()
}))

import { callAi, classifyConversations } from '../src/main/ai-engine'

const BUILTIN_PROFILE = {
  name: '默认',
  agent: 'zhixia',
  useByok: true,
  provider: 'openai-compatible',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-v4-pro',
  hasKey: true
}

beforeEach(() => {
  Object.keys(store).forEach((k) => delete store[k])
  runAgentTurnMock.mockReset()
  ensureMigratedMock.mockReset().mockResolvedValue({ ok: true })
  getActiveProfileMock.mockReset()
})

describe('callAi resolves the active profile (TODO-044)', () => {
  it('throws AI_NOT_CONFIGURED when no profile exists', async () => {
    getActiveProfileMock.mockReturnValue(null)
    await expect(callAi('s', 'u')).rejects.toThrow('AI_NOT_CONFIGURED')
    expect(runAgentTurnMock).not.toHaveBeenCalled()
  })

  it('throws AI_NOT_CONFIGURED when a key-consuming profile has no staged key', async () => {
    getActiveProfileMock.mockReturnValue({ ...BUILTIN_PROFILE, hasKey: false })
    await expect(callAi('s', 'u')).rejects.toThrow('AI_NOT_CONFIGURED')
    expect(runAgentTurnMock).not.toHaveBeenCalled()
  })

  it('runs a model-only external profile without any staged key', async () => {
    getActiveProfileMock.mockReturnValue({ name: '写作', agent: 'claude', useByok: false, provider: '', baseUrl: '', model: 'opus', hasKey: false })
    runAgentTurnMock.mockResolvedValue({ text: 'ok', exitCode: 0 })
    const res = await callAi('s', 'u')
    expect(res.content).toBe('ok')
    expect(runAgentTurnMock).toHaveBeenCalledTimes(1)
    expect(runAgentTurnMock.mock.calls[0][0]).toMatchObject({ agent: 'claude', useByok: false })
  })

  it('surfaces a failed profile migration as an actionable fatal error', async () => {
    ensureMigratedMock.mockResolvedValue({ ok: false, error: '写入 KylinKeystore 失败' })
    await expect(callAi('s', 'u')).rejects.toThrow('迁移失败')
    expect(runAgentTurnMock).not.toHaveBeenCalled()
  })
})

describe('callAi builds the task brief and runs one agent turn', () => {
  it('passes the profile and the composed brief to the runner', async () => {
    getActiveProfileMock.mockReturnValue(BUILTIN_PROFILE)
    runAgentTurnMock.mockResolvedValue({ text: '结果', exitCode: 0 })
    const res = await callAi('系统指令', '任务输入内容')
    expect(res.content).toBe('结果')
    const [runnerProfile, prompt] = runAgentTurnMock.mock.calls[0]
    expect(runnerProfile).toEqual({
      agent: 'zhixia',
      useByok: true,
      provider: 'openai-compatible',
      baseUrl: 'https://api.deepseek.com/v1',
      model: 'deepseek-v4-pro'
    })
    expect(prompt).toContain('系统指令')
    expect(prompt).toContain('任务输入内容')
    expect(prompt).toContain('任务输入')
    expect(prompt).toContain('输出要求') // explicit output contract section
    // The prompt travels via stdin inside the runner; it must never be part of
    // the runner profile (argv material).
    expect(JSON.stringify(runnerProfile)).not.toContain('任务输入内容')
  })

  it('auto-retries exactly once and only for the timeout class', async () => {
    getActiveProfileMock.mockReturnValue(BUILTIN_PROFILE)
    runAgentTurnMock
      .mockRejectedValueOnce(new ZhixiaError('timeout', 'AI 任务超时', true))
      .mockResolvedValueOnce({ text: '重试成功', exitCode: 0 })
    const res = await callAi('s', 'u')
    expect(res.content).toBe('重试成功')
    expect(runAgentTurnMock).toHaveBeenCalledTimes(2)
  })

  it('gives up after the retry bound when timeouts repeat', async () => {
    getActiveProfileMock.mockReturnValue(BUILTIN_PROFILE)
    runAgentTurnMock.mockRejectedValue(new ZhixiaError('timeout', 'AI 任务超时', true))
    await expect(callAi('s', 'u')).rejects.toThrow('AI 任务超时')
    expect(runAgentTurnMock).toHaveBeenCalledTimes(2)
  })

  it('never retries fatal classes (missing binary, config, auth)', async () => {
    getActiveProfileMock.mockReturnValue(BUILTIN_PROFILE)
    runAgentTurnMock.mockRejectedValue(new ZhixiaError('missing_binary', '未找到 zhixia 命令行工具', false))
    await expect(callAi('s', 'u')).rejects.toThrow('zhixia')
    expect(runAgentTurnMock).toHaveBeenCalledTimes(1)
  })

  it('never retries plain errors either', async () => {
    getActiveProfileMock.mockReturnValue(BUILTIN_PROFILE)
    runAgentTurnMock.mockRejectedValue(new Error('boom'))
    await expect(callAi('s', 'u')).rejects.toThrow('boom')
    expect(runAgentTurnMock).toHaveBeenCalledTimes(1)
  })
})

describe('task adapters keep their documented shapes on the runner path', () => {
  it('classifyConversations parses the runner text into the documented result', async () => {
    getActiveProfileMock.mockReturnValue(BUILTIN_PROFILE)
    runAgentTurnMock.mockResolvedValue({
      text: '[{"id":"c1","tags":["标签1","标签2"]},{"id":"c2","tags":[]}]',
      exitCode: 0
    })
    const results = await classifyConversations([
      { id: 'c1', title: '标题1', preview: '预览1' },
      { id: 'c2', title: '标题2', preview: '预览2' }
    ])
    expect(results).toEqual([
      { id: 'c1', suggestedTags: ['标签1', '标签2'] },
      { id: 'c2', suggestedTags: [] }
    ])
  })

  it('classifyConversations degrades to empty suggestions on unparseable output', async () => {
    getActiveProfileMock.mockReturnValue(BUILTIN_PROFILE)
    runAgentTurnMock.mockResolvedValue({ text: '不是 JSON 的输出', exitCode: 0 })
    const results = await classifyConversations([{ id: 'c1', title: 't', preview: 'p' }])
    expect(results).toEqual([{ id: 'c1', suggestedTags: [] }])
  })
})
