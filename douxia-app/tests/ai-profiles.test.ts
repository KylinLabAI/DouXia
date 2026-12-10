import { describe, it, expect, vi, beforeEach } from 'vitest'

// In-memory settings DB (unit environment never opens better-sqlite3).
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
  }
}))

// Secret staging is a subprocess boundary — mock it; its own contracts are
// covered by tests/zhixia.test.ts with a stand-in binary.
const { stageZhixiaSecretMock } = vi.hoisted(() => ({ stageZhixiaSecretMock: vi.fn() }))
vi.mock('../src/main/zhixia', () => ({
  stageZhixiaSecret: stageZhixiaSecretMock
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

import {
  ensureAiProfilesMigrated,
  getAiProfiles,
  saveAiProfile,
  switchAiProfile,
  deleteAiProfile,
  validateProfileDraft,
  BUILTIN_AGENT
} from '../src/main/ai-profiles'

const BUILTIN_DRAFT = {
  name: '默认',
  agent: BUILTIN_AGENT,
  useByok: true,
  provider: 'openai-compatible',
  baseUrl: 'https://api.deepseek.com/v1',
  model: 'deepseek-v4-pro'
}

beforeEach(() => {
  Object.keys(store).forEach((k) => delete store[k])
  stageZhixiaSecretMock.mockReset()
  stageZhixiaSecretMock.mockResolvedValue(undefined)
})

describe('fail-closed migration from the single-provider setup', () => {
  it('seeds one profile from the current provider setup and stages the stored key', async () => {
    store.ai_provider = 'deepseek'
    store.ai_credentials = JSON.stringify({ deepseek: { apiKey: 'sk-legacy-1', baseUrl: 'https://ds.example.com/v1', model: 'ds-custom' } })

    const res = await ensureAiProfilesMigrated()
    expect(res.ok).toBe(true)
    expect(res.seeded).toBe(true)

    // The stored key was staged through the documented secret-set flow.
    expect(stageZhixiaSecretMock).toHaveBeenCalledWith(BUILTIN_AGENT, 'sk-legacy-1')

    const { profiles, activeProfile } = getAiProfiles()
    expect(profiles).toHaveLength(1)
    expect(profiles[0]).toMatchObject({
      name: '默认',
      agent: BUILTIN_AGENT,
      useByok: true, // built-in zhixia is BYOK-only
      provider: 'openai-compatible',
      baseUrl: 'https://ds.example.com/v1',
      model: 'ds-custom',
      hasKey: true
    })
    expect(activeProfile).toBe('默认')

    // No API key remains in DouXia's settings database after migration.
    expect(store.ai_credentials).toBeUndefined()
    expect(JSON.stringify(store.ai_profiles)).not.toContain('sk-legacy-1')
    // No CeXia tri-state model_source anywhere.
    expect(store.ai_profiles).not.toContain('model_source')
  })

  it('maps the anthropic provider and falls back to provider defaults', async () => {
    store.ai_provider = 'anthropic'
    store.ai_credentials = JSON.stringify({ anthropic: { apiKey: 'sk-ant-1' } })

    const res = await ensureAiProfilesMigrated()
    expect(res.ok).toBe(true)
    const { profiles } = getAiProfiles()
    expect(profiles[0].provider).toBe('anthropic')
    expect(profiles[0].baseUrl).toContain('anthropic.com')
    expect(profiles[0].hasKey).toBe(true)
    expect(store.ai_credentials).toBeUndefined()
  })

  it('staging failure keeps the old configuration fully intact (never partial)', async () => {
    store.ai_provider = 'deepseek'
    store.ai_credentials = JSON.stringify({ deepseek: { apiKey: 'sk-legacy-2' } })
    stageZhixiaSecretMock.mockRejectedValue(new Error('写入 KylinKeystore 失败 (exit 1): backend_unavailable'))

    const res = await ensureAiProfilesMigrated()
    expect(res.ok).toBe(false)
    expect(res.error).toContain('KylinKeystore')
    // Old config untouched; nothing seeded.
    expect(store.ai_credentials).toBe(JSON.stringify({ deepseek: { apiKey: 'sk-legacy-2' } }))
    expect(store.ai_profiles).toBeUndefined()
    expect(store.ai_active_profile).toBeUndefined()
  })

  it('a fresh install (no stored key) seeds a keyless profile without staging', async () => {
    store.ai_provider = 'deepseek'
    const res = await ensureAiProfilesMigrated()
    expect(res.ok).toBe(true)
    expect(stageZhixiaSecretMock).not.toHaveBeenCalled()
    const { profiles } = getAiProfiles()
    expect(profiles[0].hasKey).toBe(false)
    expect(store.ai_credentials).toBeUndefined()
  })

  it('removes leftover credentials even when the active provider has no key (review R1 #3)', async () => {
    store.ai_provider = 'deepseek' // active provider unconfigured...
    store.ai_credentials = JSON.stringify({ openai: { apiKey: 'sk-other-provider' } }) // ...but another provider has a key
    const res = await ensureAiProfilesMigrated()
    expect(res.ok).toBe(true)
    // No API key remains in DouXia's settings database after migration.
    expect(store.ai_credentials).toBeUndefined()
  })

  it('is a no-op once the ai_profiles marker exists', async () => {
    store.ai_profiles = JSON.stringify([{ name: '已有', agent: 'claude', useByok: false, provider: '', baseUrl: '', model: '', hasKey: false }])
    const res = await ensureAiProfilesMigrated()
    expect(res.ok).toBe(true)
    expect(res.seeded).toBeUndefined()
    expect(getAiProfiles().profiles[0].name).toBe('已有')
  })
})

describe('capability-aware profile validation', () => {
  const ok = { hasKeyNow: true }

  it('built-in zhixia requires provider, model, base URL and a key', () => {
    expect(validateProfileDraft(BUILTIN_DRAFT, ok)).toBeNull()
    expect(validateProfileDraft({ ...BUILTIN_DRAFT, provider: '' }, ok)).toContain('provider')
    expect(validateProfileDraft({ ...BUILTIN_DRAFT, baseUrl: '' }, ok)).toContain('Base URL')
    expect(validateProfileDraft({ ...BUILTIN_DRAFT, model: '' }, ok)).toContain('模型')
    expect(validateProfileDraft(BUILTIN_DRAFT, { hasKeyNow: false })).toContain('API Key')
  })

  it('model-only external profiles need no key fields; BYOK externals do', () => {
    const external = { name: '写作', agent: 'claude', useByok: false, provider: '', baseUrl: '', model: 'opus' }
    expect(validateProfileDraft(external, { hasKeyNow: false })).toBeNull()
    const byok = { ...external, useByok: true }
    expect(validateProfileDraft(byok, { hasKeyNow: false })).toContain('Base URL')
    expect(validateProfileDraft({ ...byok, baseUrl: 'https://x' }, { hasKeyNow: false })).toContain('API Key')
    expect(validateProfileDraft({ ...byok, baseUrl: 'https://x' }, ok)).toBeNull()
  })

  it('rejects empty names', () => {
    expect(validateProfileDraft({ ...BUILTIN_DRAFT, name: '  ' }, ok)).toContain('名称')
  })
})

describe('profile lifecycle', () => {
  it('save stages a new draft key first, then persists (fail-closed)', async () => {
    stageZhixiaSecretMock.mockRejectedValue(new Error('boom'))
    const bad = await saveAiProfile(BUILTIN_DRAFT, 'sk-new')
    expect(bad.ok).toBe(false)
    expect(store.ai_profiles).toBeUndefined() // nothing persisted on staging failure

    stageZhixiaSecretMock.mockResolvedValue(undefined)
    const good = await saveAiProfile(BUILTIN_DRAFT, 'sk-new')
    expect(good.ok).toBe(true)
    expect(stageZhixiaSecretMock).toHaveBeenCalledWith(BUILTIN_AGENT, 'sk-new')
    const { profiles, activeProfile } = getAiProfiles()
    expect(profiles[0].hasKey).toBe(true)
    expect(activeProfile).toBe('默认') // first profile becomes active
  })

  it('updating a profile with the same agent keeps the staged key without retyping it', async () => {
    await saveAiProfile(BUILTIN_DRAFT, 'sk-1')
    const res = await saveAiProfile({ ...BUILTIN_DRAFT, model: 'ds-new' }, null)
    expect(res.ok).toBe(true)
    expect(stageZhixiaSecretMock).toHaveBeenCalledTimes(1) // no re-staging
    expect(getAiProfiles().profiles[0].model).toBe('ds-new')
    expect(getAiProfiles().profiles[0].hasKey).toBe(true)
  })

  it('changing the agent invalidates the previously staged key for validation', async () => {
    await saveAiProfile(BUILTIN_DRAFT, 'sk-1')
    // Same profile switched to an external BYOK agent without a new key → invalid.
    const res = await saveAiProfile({ ...BUILTIN_DRAFT, agent: 'codex', useByok: true, provider: '', baseUrl: 'https://x' }, null)
    expect(res.ok).toBe(false)
    // Model-only external does not need a key at all.
    const res2 = await saveAiProfile({ ...BUILTIN_DRAFT, agent: 'codex', useByok: false, provider: '', baseUrl: '', model: '' }, null)
    expect(res2.ok).toBe(true)
    expect(getAiProfiles().profiles[0].hasKey).toBe(false)
    expect(getAiProfiles().profiles[0].agent).toBe('codex')
  })

  it('save-as under a new name inherits the agent-scoped key (review R1 #2)', async () => {
    await saveAiProfile(BUILTIN_DRAFT, 'sk-1')
    // Keystore entries are scoped to the agent: a save-as of the same agent
    // needs no retyped key.
    const res = await saveAiProfile({ ...BUILTIN_DRAFT, name: '副本' }, null)
    expect(res.ok).toBe(true)
    expect(stageZhixiaSecretMock).toHaveBeenCalledTimes(1)
    expect(getAiProfiles().profiles.find((p) => p.name === '副本')?.hasKey).toBe(true)
  })

  it('saving a new key over another profile of the same agent requires explicit confirmation (review R1 #1)', async () => {
    await saveAiProfile(BUILTIN_DRAFT, 'sk-1')
    // Second built-in profile with a NEW key → the per-agent keystore entry
    // would be overwritten; refuse until the caller confirms.
    const draftB = { ...BUILTIN_DRAFT, name: 'B' }
    const refused = await saveAiProfile(draftB, 'sk-2')
    expect(refused.ok).toBe(false)
    expect(refused.needsKeyOverwriteConfirm).toBe(true)
    expect(refused.error).toContain('覆盖')
    expect(getAiProfiles().profiles.find((p) => p.name === 'B')).toBeUndefined() // nothing persisted

    // Model-only external B (different agent) is unaffected by zhixia's key.
    const extB = await saveAiProfile({ ...draftB, agent: 'claude', useByok: false, provider: '', baseUrl: '', model: 'm' }, null)
    expect(extB.ok).toBe(true)

    // With explicit confirmation the overwrite proceeds.
    const confirmed = await saveAiProfile(draftB, 'sk-2', { confirmKeyOverwrite: true })
    expect(confirmed.ok).toBe(true)
    expect(stageZhixiaSecretMock).toHaveBeenLastCalledWith(BUILTIN_AGENT, 'sk-2')
    expect(getAiProfiles().profiles.find((p) => p.name === 'B')?.hasKey).toBe(true)
  })

  it('switch and delete maintain the active pointer', async () => {
    await saveAiProfile(BUILTIN_DRAFT, 'sk-1')
    await saveAiProfile({ name: '写作', agent: 'claude', useByok: false, provider: '', baseUrl: '', model: 'm' }, null)

    expect(switchAiProfile('写作').ok).toBe(true)
    expect(getAiProfiles().activeProfile).toBe('写作')
    expect(switchAiProfile('不存在').ok).toBe(false)

    expect(deleteAiProfile('不存在').ok).toBe(false)
    expect(deleteAiProfile('写作').ok).toBe(true)
    expect(getAiProfiles().activeProfile).toBe('默认') // falls back to the first remaining
    expect(deleteAiProfile('默认').ok).toBe(true)
    expect(getAiProfiles().profiles).toHaveLength(0)
    expect(getAiProfiles().activeProfile).toBeNull()
  })
})
