import { defineStore } from 'pinia'
import { ref } from 'vue'

const MASK = '********' // sentinel shown in the API Key field when a provider is configured

export const useSettingsStore = defineStore('settings', () => {
  const aiProvider = ref<string>('deepseek')
  const aiStatus = ref<Record<string, { configured: boolean; baseUrl: string }>>({}) // 各提供方是否已配置 key + 默认/已存 baseUrl
  const activeApiKey = ref<string>('') // 当前提供方 API Key（编辑字段，已配置显示掩码）
  const activeBaseUrl = ref<string>('') // 当前提供方 Base URL（留空表示沿用已存值/默认值）
  const autoCapture = ref<boolean>(false)
  const loading = ref(false)

  // Reflect the active provider's state into the editable fields: show the API Key
  // field as a mask when configured (real key is never held in the renderer), and
  // always show the base URL (stored override, else the provider default).
  function syncActiveField() {
    const s = aiStatus.value[aiProvider.value]
    activeApiKey.value = s && s.configured ? MASK : ''
    activeBaseUrl.value = (s && s.baseUrl) || ''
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
      const status = await window.api.settings.getAiStatus()
      if (status.success) aiStatus.value = status.data || {}
    } finally {
      loading.value = false
    }
    syncActiveField()
  }

  async function saveSettings() {
    await window.api.settings.set('ai_provider', aiProvider.value)
    // Empty key (or the mask) means "keep the existing key"; only a freshly typed
    // value overwrites it. Base URL is likewise only updated when non-empty.
    const key = activeApiKey.value === MASK ? '' : activeApiKey.value.trim()
    const url = activeBaseUrl.value.trim()
    await window.api.settings.setAiCredential(aiProvider.value, key, url)
    await window.api.settings.set('auto_capture', autoCapture.value.toString())
    const status = await window.api.settings.getAiStatus()
    if (status.success) aiStatus.value = status.data || {}
    // Revert the editable field to the mask so the typed plaintext is not retained.
    syncActiveField()
  }

  async function testAiConnection() {
    const key = activeApiKey.value === MASK ? '' : activeApiKey.value
    return await window.api.settings.testAi(aiProvider.value, key, activeBaseUrl.value)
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
    autoCapture,
    loading,
    loadSettings,
    saveSettings,
    testAiConnection,
    setActiveProvider
  }
})
