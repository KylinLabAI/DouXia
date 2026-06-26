import { defineStore } from 'pinia'
import { ref } from 'vue'
import type { Tag } from './conversations'

export const useTagStore = defineStore('tags', () => {
  const tags = ref<Tag[]>([])
  const loading = ref(false)

  async function fetchTags() {
    loading.value = true
    try {
      const result = await window.api.tags.list()
      if (result.success) {
        tags.value = result.data
      }
    } finally {
      loading.value = false
    }
  }

  async function createTag(name: string, color?: string) {
    const result = await window.api.tags.create(name, color)
    if (result.success) {
      await fetchTags()
    }
    return result
  }

  async function updateTag(id: number, data: { name?: string; color?: string }) {
    const result = await window.api.tags.update(id, data)
    if (result.success) {
      await fetchTags()
    }
    return result
  }

  async function deleteTag(id: number) {
    const result = await window.api.tags.delete(id)
    if (result.success) {
      await fetchTags()
    }
    return result
  }

  async function batchAssign(conversationIds: string[], tagIds: number[]) {
    return await window.api.tags.batchAssign(conversationIds, tagIds)
  }

  return { tags, loading, fetchTags, createTag, updateTag, deleteTag, batchAssign }
})
