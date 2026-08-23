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
  secretHealth: vi.fn(),
}
;(global as any).window = { api: { settings: settingsApi } }

describe('settings store — API key handling', () => {
  beforeEach(() => {
    setActivePinia(createPinia())
    vi.clearAllMocks()
    settingsApi.getAll.mockResolvedValue({
      success: true,
      data: {
        ai_api_key: '****1234', // masked value returned by getAll()
        ai_provider: 'deepseek',
        ai_base_url: '',
        auto_capture: 'false',
      },
    })
    settingsApi.set.mockResolvedValue({ success: true })
  })

  it('never loads the mask into the editable field (avoids re-encrypting it)', async () => {
    const store = useSettingsStore()
    await store.loadSettings()
    expect(store.aiApiKey).toBe('') // mask must NOT be placed in the input
  })

  it('does NOT overwrite the stored key when the field is empty (corruption fix)', async () => {
    const store = useSettingsStore()
    await store.loadSettings()
    await store.saveSettings()
    const keys = settingsApi.set.mock.calls.map((c) => c[0])
    expect(keys).not.toContain('ai_api_key') // key preserved
    expect(keys).toContain('ai_provider') // other settings still saved
  })

  it('writes the key when the user actually enters one', async () => {
    const store = useSettingsStore()
    await store.loadSettings()
    store.aiApiKey = 'sk-new-9999'
    await store.saveSettings()
    const keyCall = settingsApi.set.mock.calls.find((c) => c[0] === 'ai_api_key')
    expect(keyCall).toBeTruthy()
    expect(keyCall?.[1]).toBe('sk-new-9999')
  })
})
