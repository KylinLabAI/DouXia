import { defineStore } from 'pinia'
import { ref } from 'vue'

export interface Conversation {
  id: string
  doubao_id: string | null
  vendor: string
  vendor_id: string | null
  title: string
  source_url: string | null
  status: string
  summary: string | null
  quality_score: number | null
  message_count: number
  created_at: string
  updated_at: string
  deleted_at: string | null
  tags?: Tag[]
  matchSnippet?: string
}

export interface Message {
  id: string
  conversation_id: string
  role: 'user' | 'assistant'
  content: string
  seq_order: number
  created_at: string
}

export interface Tag {
  id: number
  name: string
  color: string
  created_at: string
  conversation_count?: number
}

export const useConversationStore = defineStore('conversations', () => {
  const items = ref<Conversation[]>([])
  const total = ref(0)
  const loading = ref(false)
  const currentPage = ref(1)
  const pageSize = ref(20)
  const selectedIds = ref<string[]>([])

  // Filters
  const filterStatus = ref<string>('')
  const filterVendor = ref<string>('')
  const filterTagIds = ref<number[]>([])
  const filterKeyword = ref('')
  const filterDateFrom = ref('')
  const filterDateTo = ref('')

  async function fetchList() {
    loading.value = true
    try {
      const result = await window.api.conversations.list({
        page: currentPage.value,
        pageSize: pageSize.value,
        status: filterStatus.value || undefined,
        vendor: filterVendor.value || undefined,
        tagIds: filterTagIds.value.length > 0 ? filterTagIds.value : undefined,
        keyword: filterKeyword.value || undefined,
        dateFrom: filterDateFrom.value || undefined,
        dateTo: filterDateTo.value || undefined
      })
      if (result.success) {
        items.value = result.data.items
        total.value = result.data.total
      }
    } finally {
      loading.value = false
    }
  }

  async function search(query: string) {
    loading.value = true
    try {
      const result = await window.api.conversations.search({
        query,
        page: currentPage.value,
        pageSize: pageSize.value
      })
      if (result.success) {
        items.value = result.data.items
        total.value = result.data.total
      }
    } finally {
      loading.value = false
    }
  }

  async function batchDelete(ids: string[]) {
    const result = await window.api.conversations.batchDelete([...ids])
    if (result.success) {
      await fetchList()
      selectedIds.value = []
    }
    return result
  }

  async function batchArchive(ids: string[]) {
    const result = await window.api.conversations.batchArchive([...ids])
    if (result.success) {
      await fetchList()
      selectedIds.value = []
    }
    return result
  }

  async function batchStatus(ids: string[], status: string) {
    const result = await window.api.conversations.batchStatus([...ids], status)
    if (result.success) {
      await fetchList()
      selectedIds.value = []
    }
    return result
  }

  async function restore(ids: string[]) {
    const result = await window.api.conversations.restore([...ids])
    if (result.success) {
      await fetchList()
      selectedIds.value = []
    }
    return result
  }

  async function purge(ids: string[]) {
    const result = await window.api.conversations.purge([...ids])
    if (result.success) {
      await fetchList()
      selectedIds.value = []
    }
    return result
  }

  async function purgeAll() {
    const result = await window.api.conversations.purgeAll()
    if (result.success) {
      await fetchList()
      selectedIds.value = []
    }
    return result
  }

  function toggleSelection(id: string) {
    const idx = selectedIds.value.indexOf(id)
    if (idx >= 0) {
      selectedIds.value.splice(idx, 1)
    } else {
      selectedIds.value.push(id)
    }
  }

  function selectAll() {
    selectedIds.value = items.value.map((i) => i.id)
  }

  function clearSelection() {
    selectedIds.value = []
  }

  return {
    items,
    total,
    loading,
    currentPage,
    pageSize,
    selectedIds,
    filterStatus,
    filterVendor,
    filterTagIds,
    filterKeyword,
    filterDateFrom,
    filterDateTo,
    fetchList,
    search,
    batchDelete,
    batchArchive,
    batchStatus,
    restore,
    purge,
    purgeAll,
    toggleSelection,
    selectAll,
    clearSelection
  }
})
