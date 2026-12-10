import { describe, it, expect, vi, beforeEach } from 'vitest'

// In the unit (vitest) environment the better-sqlite3 DB is never opened, so
// getSetting() would throw. Mock it with an in-memory map to exercise the
// provider resolution logic without a real database.
//
// Note: the raw-HTTP `testConnection` was removed in TODO-043 — settings-side
// connection testing is now a real one-turn ZhiXia agent probe (zhixia.ts /
// ai-profiles.ts). Only the provider-resolution helpers used by the AI task
// engine remain here (their execution wiring is migrated in TODO-044).
const { store, getSettingMock } = vi.hoisted(() => {
  const store: Record<string, string | null> = {}
  return { store, getSettingMock: (key: string) => (key in store ? store[key] : null) }
})
vi.mock('../src/main/database', () => ({ getSetting: getSettingMock }))

import { getProviderConfig, getProviderDefaultBaseUrl } from '../src/main/ai-engine'

describe('per-provider credentials (legacy engine, migrated in TODO-044)', () => {
  beforeEach(() => {
    Object.keys(store).forEach((k) => delete store[k])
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

  it('getProviderConfig reports no key when the credential map is empty (post-migration state)', () => {
    // After a successful TODO-043 migration the `ai_credentials` row is gone —
    // the legacy engine must fail closed with AI_NOT_CONFIGURED (callAi throws),
    // never invent a key.
    store.ai_provider = 'deepseek'
    const d = getProviderConfig()
    expect(d.apiKey).toBe('')
  })
})
