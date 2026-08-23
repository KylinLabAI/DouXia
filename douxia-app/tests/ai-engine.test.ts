import { describe, it, expect, vi, beforeEach } from 'vitest'
import { testConnection } from '../src/main/ai-engine'

// Exercises testConnection's OpenAI-compatible branch with an explicit key.
// (The stored-key fallback path relies on getSetting, which requires the real
// DB module; the renderer store test covers the save/load corruption fix.)
describe('testConnection uses the provided key', () => {
  beforeEach(() => {
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(global as any).fetch = vi.fn().mockResolvedValue({ ok: true, text: async () => '' })
  })

  it('sends the provided key for OpenAI-compatible providers', async () => {
    const res = await testConnection('deepseek', 'sk-provided-1111', '')
    expect(res.success).toBe(true)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const auth = (global as any).fetch.mock.calls[0][1].headers.Authorization
    expect(auth).toBe('Bearer sk-provided-1111')
  })

  it('sends the provided key for Anthropic providers', async () => {
    const res = await testConnection('anthropic', 'sk-ant-2222', '')
    expect(res.success).toBe(true)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const auth = (global as any).fetch.mock.calls[0][1].headers['x-api-key']
    expect(auth).toBe('sk-ant-2222')
  })
})
