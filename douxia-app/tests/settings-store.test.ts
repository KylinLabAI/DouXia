import { describe, it, expect, beforeEach, vi } from 'vitest'
import { setActivePinia, createPinia } from 'pinia'
import { useSettingsStore } from '../src/renderer/src/stores/settings'

// The renderer store talks to main via window.api — mock only that surface.
const settingsApi = {
  getAll: vi.fn(),
  set: vi.fn(),
  get: vi.fn(),
  testAi: vi.fn(),
  getProviderDefaults: vi.fn(),
  getAiStatus: vi.fn(),
  setAiCredential: vi.fn(),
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

describe('settings store — per-provider AI credentials', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    settingsApi.getAll.mockResolvedValue({
      success: true,
      data: {
        ai_provider: 'deepseek',
        auto_capture: 'false',
      },
    })
    settingsApi.getAiStatus.mockResolvedValue({
      success: true,
      data: {
        deepseek: { configured: true, baseUrl: 'https://api.deepseek.com', maskedKey: 'sk****8888', model: '' },
        openai: { configured: false, baseUrl: 'https://api.openai.com/v1', maskedKey: '', model: '' },
        doubao: { configured: false, baseUrl: 'https://ark.cn-beijing.volces.com/api/v3', maskedKey: '', model: '' },
        qwen: { configured: false, baseUrl: 'https://dashscope.aliyuncs.com/compatible-mode/v1', maskedKey: '', model: '' },
        anthropic: { configured: false, baseUrl: 'https://api.anthropic.com', maskedKey: '', model: '' },
      },
    })
    settingsApi.set.mockResolvedValue({ success: true })
    settingsApi.setAiCredential.mockResolvedValue({ success: true })
    settingsApi.getProviderDefaults.mockResolvedValue({ success: true, data: [] })
  })

  it('shows a mask (not the real key) for a configured provider, empty for unconfigured', async () => {
    const store = useSettingsStore()
    await store.loadSettings()
    expect(store.aiStatus.deepseek.configured).toBe(true)
    expect(store.activeApiKey).toBe('sk****8888') // configured → masked preview, never the real key
    store.setActiveProvider('openai')
    expect(store.activeApiKey).toBe('') // unconfigured → empty
  })

  it('preserves the stored key when the field is untouched (corruption fix)', async () => {
    const store = useSettingsStore()
    await store.loadSettings()
    await store.saveSettings()
    const credCall = settingsApi.setAiCredential.mock.calls[0]
    expect(credCall[0]).toBe('deepseek')
    expect(credCall[1]).toBeNull() // field untouched (mask sentinel) → null keeps the stored key
    const setKeys = settingsApi.set.mock.calls.map((c) => c[0])
    expect(setKeys).not.toContain('ai_api_key') // legacy global key never written
  })

  it('writes the key when the user actually enters one', async () => {
    const store = useSettingsStore()
    await store.loadSettings()
    store.activeApiKey = 'sk-new-9999'
    await store.saveSettings()
    const credCall = settingsApi.setAiCredential.mock.calls.find((c) => c[0] === 'deepseek')
    expect(credCall).toBeTruthy()
    expect(credCall?.[1]).toBe('sk-new-9999')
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
