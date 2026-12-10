import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useSettingsStore } from '../src/renderer/src/stores/settings'

// The renderer store talks to main via window.api — mock only that surface.
// TODO-043: the AI settings surface is profile-based; keys never cross the
// bridge (profile rows carry `hasKey` only).
const settingsApi = {
  getAll: vi.fn(),
  set: vi.fn(),
  get: vi.fn(),
  getAiProfiles: vi.fn(),
  saveAiProfile: vi.fn(),
  switchAiProfile: vi.fn(),
  deleteAiProfile: vi.fn(),
  zhixiaDiscover: vi.fn(),
  zhixiaModels: vi.fn(),
  testAiConnection: vi.fn(),
  secretHealth: vi.fn(),
}
// loadSettings() also回填 note_* refs (plan §7), so the mock needs the notes API too.
// Non-default values so the backfill assertion can tell "loaded" from "untouched".
const notesApi = {
  configGet: vi.fn().mockResolvedValue({
    success: true,
    data: {
      note_local_folder: '/mock/notes',
      note_repo_url: 'https://example.com/notes.git',
      note_default_format: 'folder',
      note_git_auto_push: true,
      note_subdir_by_topic: false
    }
  }),
  configSet: vi.fn(),
}
;(global as any).window = { api: { settings: settingsApi, notes: notesApi } }

const twoProfiles = {
  profiles: [
    { name: '默认', agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://api.deepseek.com/v1', model: 'deepseek-v4-pro', hasKey: true },
    { name: '写作', agent: 'claude', useByok: false, provider: '', baseUrl: '', model: '', hasKey: false }
  ],
  activeProfile: '默认'
}

describe('settings store — AI profiles (TODO-043)', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    settingsApi.getAll.mockResolvedValue({ success: true, data: { auto_capture: 'false' } })
    settingsApi.getAiProfiles.mockResolvedValue({ success: true, data: twoProfiles })
    settingsApi.zhixiaDiscover.mockResolvedValue({
      success: true,
      data: { ok: true, agents: [{ tool: 'zhixia', available: true, compatible: true, version: '1.0', reason: '' }] }
    })
    settingsApi.saveAiProfile.mockResolvedValue({ success: true, data: twoProfiles })
    settingsApi.testAiConnection.mockResolvedValue({ success: true, data: { success: true, message: '连接成功' } })
  })

  it('loads profiles, marks the active one, and keeps the key out of the renderer', async () => {
    const store = useSettingsStore()
    await store.loadSettings()
    expect(store.profiles).toHaveLength(2)
    expect(store.activeProfile).toBe('默认')
    expect(store.migrationError).toBe('')
    // Draft is seeded from the active profile; hasKey is a marker, never a value.
    expect(store.draft.name).toBe('默认')
    expect(store.draft.agent).toBe('zhixia')
    expect(store.hasUsableKey()).toBe(true) // stored-key marker, not a value
    expect(JSON.stringify(store.draft)).not.toContain('apiKey')
  })

  it('surfaces a migration failure as an actionable error instead of dropping config', async () => {
    settingsApi.getAiProfiles.mockResolvedValue({ success: false, error: { code: 'AI_MIGRATION_FAILED', message: '写入 KylinKeystore 失败' } })
    const store = useSettingsStore()
    await store.loadSettings()
    expect(store.migrationError).toContain('写入 KylinKeystore 失败')
    expect(store.profiles).toHaveLength(0)
  })

  it('shows discovery failure as unavailable (never an empty agent list)', async () => {
    settingsApi.zhixiaDiscover.mockResolvedValue({ success: true, data: { ok: false, reason: 'not found' } })
    const store = useSettingsStore()
    await store.loadSettings()
    expect(store.discovery.ok).toBe(false)
    expect(store.discovery.reason).toBe('not found')
    expect(store.discovery.agents).toHaveLength(0)
  })

  it('sends the typed draft key on save and null when the stored key is kept', async () => {
    const store = useSettingsStore()
    await store.loadSettings()
    store.draft.model = 'deepseek-new'
    await store.saveAiProfile()
    const call = settingsApi.saveAiProfile.mock.calls[0]
    expect(call[0].name).toBe('默认')
    expect(call[0].model).toBe('deepseek-new')
    expect(call[1]).toBeNull() // no typed key → null keeps the stored one

    store.draftKey = 'sk-typed-1234'
    await store.saveAiProfile()
    const call2 = settingsApi.saveAiProfile.mock.calls[1]
    expect(call2[1]).toBe('sk-typed-1234')
  })

  it('save-as persists under the new name and selects it for editing', async () => {
    settingsApi.saveAiProfile.mockResolvedValue({
      success: true,
      data: {
        profiles: [...twoProfiles.profiles, { name: '副本', agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://x', model: 'm', hasKey: true }],
        activeProfile: '默认'
      }
    })
    const store = useSettingsStore()
    await store.loadSettings()
    const res = await store.saveAiProfileAs('副本')
    expect(res.success).toBe(true)
    const call = settingsApi.saveAiProfile.mock.calls[0]
    expect(call[0].name).toBe('副本')
    expect(store.draft.name).toBe('副本')
  })

  it('switches and deletes profiles through IPC and reflects the returned state', async () => {
    settingsApi.switchAiProfile.mockResolvedValue({ success: true, data: { ...twoProfiles, activeProfile: '写作' } })
    settingsApi.deleteAiProfile.mockResolvedValue({
      success: true,
      data: { profiles: twoProfiles.profiles.slice(1), activeProfile: '写作' }
    })
    const store = useSettingsStore()
    await store.loadSettings()

    await store.activateProfile('写作')
    expect(settingsApi.switchAiProfile).toHaveBeenCalledWith('写作')
    expect(store.activeProfile).toBe('写作')

    await store.removeProfile('默认')
    expect(settingsApi.deleteAiProfile).toHaveBeenCalledWith('默认')
    expect(store.profiles).toHaveLength(1)
    expect(store.draft.name).toBe('') // deleted profile was loaded in the draft → reset
  })

  it('returns the real-turn probe verdict from the data envelope', async () => {
    settingsApi.testAiConnection.mockResolvedValue({ success: true, data: { success: false, message: '连接失败: 请检查模型 / provider / Base URL / API Key 配置' } })
    const store = useSettingsStore()
    await store.loadSettings()
    const res = await store.testAiConnection()
    expect(res.success).toBe(false)
    expect(res.message).toContain('连接失败')
    const call = settingsApi.testAiConnection.mock.calls[0]
    expect(call[0].agent).toBe('zhixia')
    expect(call[1]).toBeUndefined() // no typed draft key → no key crosses the bridge
  })

  it('loadSettings backfills the note_* refs (plan §7)', async () => {
    const store = useSettingsStore()
    await store.loadSettings()
    expect(store.noteLocalFolder).toBe('/mock/notes')
    expect(store.noteRepoUrl).toBe('https://example.com/notes.git')
    expect(store.noteDefaultFormat).toBe('folder')
    expect(store.noteGitAutoPush).toBe(true)
    expect(store.noteSubdirByTopic).toBe(false)
  })
})
