import { defineStore } from 'pinia'
import { ref } from 'vue'

// Holds the masked preview currently shown in the API Key field. Used as the
// "keep existing key" sentinel: if the field still equals this on save, the user
// didn't change it, so we keep the stored key (otherwise we set/clear it).
let maskedKeySentinel = ''

export const useSettingsStore = defineStore('settings', () => {
  const aiProvider = ref<string>('deepseek')
  const aiStatus = ref<Record<string, { configured: boolean; baseUrl: string; model: string; maskedKey: string }>>({}) // 各提供方是否已配置 key + 默认/已存 baseUrl/model
  const activeApiKey = ref<string>('') // 当前提供方 API Key（编辑字段，已配置显示掩码）
  const activeBaseUrl = ref<string>('') // 当前提供方 Base URL（留空表示沿用已存值/默认值）
  const activeModel = ref<string>('') // 当前提供方 Model（留空表示沿用默认值）
  const providerDefaults = ref<Record<string, { defaultBaseUrl: string; defaultModel: string }>>({}) // 提供方默认 Base URL / Model（用于占位提示）
  const autoCapture = ref<boolean>(false)
  const loading = ref(false)

  // Knowledge notes (Phase 1)
  const noteLocalFolder = ref<string>('')
  const noteRepoUrl = ref<string>('')
  const noteDefaultFormat = ref<string>('auto')
  const noteGitAutoPush = ref<boolean>(false)
  const noteSubdirByTopic = ref<boolean>(true)

  // Reflect the active provider's state into the editable fields: show the API Key
  // field as a mask when configured (real key is never held in the renderer), and
  // always show the base URL and model (stored override, else the provider default).
  function syncActiveField() {
    const s = aiStatus.value[aiProvider.value]
    // Show a masked preview (first 2 + last 2 chars) of the configured key so the
    // user can recognise it, instead of a hardcoded "********".
    maskedKeySentinel = (s && s.configured && s.maskedKey) ? s.maskedKey : ''
    activeApiKey.value = maskedKeySentinel
    activeBaseUrl.value = (s && s.baseUrl) || ''
    activeModel.value = (s && s.model) || providerDefaults.value[aiProvider.value]?.defaultModel || ''
  }

  async function loadSettings() {
    loading.value = true
    try {
      const result = await window.api.settings.getAll()
      if (result.success) {
        const s = result.data
        aiProvider.value = s.ai_provider || 'deepseek'
        autoCapture.value = s.auto_capture === 'true'
      }
      const defaults = await window.api.settings.getProviderDefaults()
      if (defaults.success) {
        const arr = (defaults.data as { provider: string; defaultBaseUrl: string; defaultModel: string }[]) || []
        const map: Record<string, { defaultBaseUrl: string; defaultModel: string }> = {}
        for (const d of arr) map[d.provider] = { defaultBaseUrl: d.defaultBaseUrl, defaultModel: d.defaultModel }
        providerDefaults.value = map
      }
      const status = await window.api.settings.getAiStatus()
      if (status.success) aiStatus.value = status.data || {}
    } finally {
      loading.value = false
    }
    // Plan §7: loadSettings also回填 the note_* refs, so any consumer that
    // only calls loadSettings gets a non-empty note folder and format.
    // Best-effort: a failing notes API must not abort the settings bootstrap.
    try {
      await loadNoteSettings()
    } catch {
      // keep the default note_* refs
    }
    syncActiveField()
  }

  async function saveSettings() {
    await window.api.settings.set('ai_provider', aiProvider.value)
    // MASK means "keep the existing saved key" (field untouched). An empty
    // (non-mask) value means the user cleared it → clear the stored key.
    // Anything else overwrites it. Base URL is only updated when non-empty.
    // Model: empty means "use the provider default" and explicitly clears any
    // stored custom model so the field reverts to the default.
    const key = activeApiKey.value === maskedKeySentinel ? null : activeApiKey.value.trim()
    const url = activeBaseUrl.value.trim()
    const model = activeModel.value.trim()
    await window.api.settings.setAiCredential(aiProvider.value, key, url, model)
    await window.api.settings.set('auto_capture', autoCapture.value.toString())
    const status = await window.api.settings.getAiStatus()
    if (status.success) aiStatus.value = status.data || {}
    // Revert the editable field to the mask so the typed plaintext is not retained.
    syncActiveField()
  }

  async function testAiConnection() {
    const key = activeApiKey.value === maskedKeySentinel ? '' : activeApiKey.value
    return await window.api.settings.testAi(aiProvider.value, key, activeBaseUrl.value, activeModel.value)
  }

  async function loadNoteSettings() {
    const result = await window.api.notes.configGet()
    if (result.success && result.data) {
      noteLocalFolder.value = result.data.note_local_folder || ''
      noteRepoUrl.value = result.data.note_repo_url || ''
      noteDefaultFormat.value = result.data.note_default_format || 'auto'
      noteGitAutoPush.value = !!result.data.note_git_auto_push
      noteSubdirByTopic.value = !!result.data.note_subdir_by_topic
    }
  }

  async function saveNoteSettings() {
    return await window.api.notes.configSet({
      note_local_folder: noteLocalFolder.value.trim(),
      note_repo_url: noteRepoUrl.value.trim(),
      note_default_format: noteDefaultFormat.value,
      note_git_auto_push: noteGitAutoPush.value,
      note_subdir_by_topic: noteSubdirByTopic.value
    })
  }

  function setActiveProvider(provider: string) {
    aiProvider.value = provider
    syncActiveField()
  }

  return {
    aiProvider,
    aiStatus,
    activeApiKey,
    activeBaseUrl,
    activeModel,
    providerDefaults,
    autoCapture,
    loading,
    noteLocalFolder,
    noteRepoUrl,
    noteDefaultFormat,
    noteGitAutoPush,
    noteSubdirByTopic,
    loadSettings,
    saveSettings,
    testAiConnection,
    loadNoteSettings,
    saveNoteSettings,
    setActiveProvider
  }
})
