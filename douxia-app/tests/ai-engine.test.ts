import { describe, it, expect, vi, beforeEach } from 'vitest'

// In the unit (vitest) environment the better-sqlite3 DB is never opened, so
// getSetting() would throw. Mock it with an in-memory map to exercise the
// per-provider resolution logic without a real database.
const { store, getSettingMock } = vi.hoisted(() => {
  const store: Record<string, string | null> = {}
  return { store, getSettingMock: (key: string) => (key in store ? store[key] : null) }
})
vi.mock('../src/main/database', () => ({ getSetting: getSettingMock }))

import { testConnection, getProviderConfig, getProviderDefaultBaseUrl } from '../src/main/ai-engine'

describe('testConnection uses the provided key', () => {
  beforeEach(() => {
    Object.keys(store).forEach((k) => delete store[k])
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

describe('per-provider credentials', () => {
  beforeEach(() => {
    Object.keys(store).forEach((k) => delete store[k])
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    ;(global as any).fetch = vi.fn().mockResolvedValue({ ok: true, text: async () => '' })
  })

  it('getProviderConfig reads the active provider key from ai_credentials', () => {
    store.ai_credentials = JSON.stringify({
      deepseek: { apiKey: 'sk-deepseek-1', baseUrl: '' },
      openai: { apiKey: 'sk-openai-2', baseUrl: 'https://oa.example.com/v1' }
    })
    store.ai_provider = 'deepseek'
    const d = getProviderConfig()
    expect(d.apiKey).toBe('sk-deepseek-1')
    expect(d.baseUrl).toBe(getProviderDefaultBaseUrl('deepseek')) // falls back to provider default when unset
    store.ai_provider = 'openai'
    const o = getProviderConfig()
    expect(o.apiKey).toBe('sk-openai-2')
    expect(o.baseUrl).toBe('https://oa.example.com/v1')
  })

  it('testConnection falls back to the stored per-provider key when none is passed', async () => {
    store.ai_credentials = JSON.stringify({ deepseek: { apiKey: 'sk-stored-xyz' } })
    const res = await testConnection('deepseek', '', '')
    expect(res.success).toBe(true)
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    const auth = (global as any).fetch.mock.calls[0][1].headers.Authorization
    expect(auth).toBe('Bearer sk-stored-xyz')
  })

  it('testConnection fails when the active provider has no usable key (per-provider isolation)', async () => {
    // No ai_credentials entry for the active provider → must report failure,
    // never silently fall through to an HTTP success or reuse another provider's key.
    const res = await testConnection('deepseek', '', '')
    expect(res.success).toBe(false)
    expect(res.message).toContain('请先配置该提供方的 API Key')
    // eslint-disable-next-line @typescript-eslint/no-explicit-any
    expect((global as any).fetch).not.toHaveBeenCalled()
  })
})
