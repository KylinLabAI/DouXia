import { defineStore } from 'pinia'
import { ref } from 'vue'

export const useSettingsStore = defineStore('settings', () => {
  const aiProvider = ref<string>('deepseek')
  const aiApiKey = ref<string>('')
  const aiBaseUrl = ref<string>('')
  const autoCapture = ref<boolean>(false)
  const loading = ref(false)

  async function loadSettings() {
    loading.value = true
    try {
      const result = await window.api.settings.getAll()
      if (result.success) {
        const s = result.data
        aiProvider.value = s.ai_provider || 'deepseek'
        // Never load the masked value into the editable field — saving it back
        // would re-encrypt the mask ("****1234") and destroy the real key.
        // Leave empty so the user types a new key only when they want to change it.
        aiApiKey.value = ''
        aiBaseUrl.value = s.ai_base_url || ''
        autoCapture.value = s.auto_capture === 'true'
      }
    } finally {
      loading.value = false
    }
  }

  async function saveSettings() {
    await window.api.settings.set('ai_provider', aiProvider.value)
    // Only overwrite the stored key when the user actually entered one. Leaving
    // the field empty preserves the existing key (see loadSettings).
    if (aiApiKey.value.trim() !== '') {
      await window.api.settings.set('ai_api_key', aiApiKey.value)
    }
    await window.api.settings.set('ai_base_url', aiBaseUrl.value)
    await window.api.settings.set('auto_capture', autoCapture.value.toString())
  }

  async function testAiConnection() {
    return await window.api.settings.testAi(aiProvider.value, aiApiKey.value, aiBaseUrl.value)
  }

  return {
    aiProvider,
    aiApiKey,
    aiBaseUrl,
    autoCapture,
    loading,
    loadSettings,
    saveSettings,
    testAiConnection
  }
})
