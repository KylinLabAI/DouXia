import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface PromptTemplate {
  key: string
  name: string
  description: string
  prompt: string | null
  isModified: boolean
  updated_at: string | null
}

export const usePromptStore = defineStore('prompts', () => {
  const prompts = ref<PromptTemplate[]>([])
  const loading = ref(false)

  async function fetchPrompts() {
    loading.value = true
    try {
      const result = await window.api.prompts.list()
      if (result.success) {
        prompts.value = result.data
      }
    } finally {
      loading.value = false
    }
  }

  async function updatePrompt(key: string, prompt: string) {
    const result = await window.api.prompts.update(key, prompt)
    if (result.success) {
      await fetchPrompts()
    }
    return result
  }

  async function resetPrompt(key: string) {
    const result = await window.api.prompts.reset(key)
    if (result.success) {
      await fetchPrompts()
    }
    return result
  }

  return { prompts, loading, fetchPrompts, updatePrompt, resetPrompt }
})
