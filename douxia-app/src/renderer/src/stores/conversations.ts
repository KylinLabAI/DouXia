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
  group_name?: string | null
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
  attachments?: MessageAttachment[]
}

/** Image/video attachment of a message (TODO-001). */
export interface MessageAttachment {
  id: string
  message_id: string
  type: 'image' | 'video'
  /** 'local' = imported file (served via the douxia-media:// protocol);
   *  'link' = original URL, rendered directly, never downloaded. */
  source: 'link' | 'local'
  url: string | null
  local_path: string | null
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
  const filterGroup = ref<string>('')
  const filterTagIds = ref<number[]>([])
  const filterKeyword = ref('')
  const filterDateFrom = ref('')
  const filterDateTo = ref('')

  // Platform groups (项目 / Group) available for the group filter dropdown
  const groups = ref<{ group_name: string; count: number }[]>([])

  async function fetchList() {
    loading.value = true
    try {
      const result = await window.api.conversations.list({
        page: currentPage.value,
        pageSize: pageSize.value,
        status: filterStatus.value || undefined,
        vendor: filterVendor.value || undefined,
        group: filterGroup.value || undefined,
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

  async function fetchGroups(vendor?: string) {
    try {
      // Scope the counts to the status the list itself uses, so an option's
      // count always matches what selecting it will show.
      const result = await window.api.conversations.groups(vendor, filterStatus.value || undefined)
      if (result.success) groups.value = result.data
    } catch {
      // The group filter is optional UI — never break the list on failure.
    }
  }

  async function search(query: string) {
    loading.value = true
    try {
      const result = await window.api.conversations.search({
        query,
        page: currentPage.value,
        pageSize: pageSize.value,
        group: filterGroup.value || undefined
      })
      if (result.success) {
        items.value = result.data.items
        total.value = result.data.total
      }
    } finally {
      loading.value = false
    }
  }

  // Status mutations change which rows a group count covers — refresh both.
  async function refreshListAndGroups() {
    await fetchList()
    await fetchGroups(filterVendor.value || undefined)
  }

  async function batchDelete(ids: string[]) {
    const result = await window.api.conversations.batchDelete([...ids])
    if (result.success) {
      await refreshListAndGroups()
      selectedIds.value = []
    }
    return result
  }

  async function batchArchive(ids: string[]) {
    const result = await window.api.conversations.batchArchive([...ids])
    if (result.success) {
      await refreshListAndGroups()
      selectedIds.value = []
    }
    return result
  }

  async function batchStatus(ids: string[], status: string) {
    const result = await window.api.conversations.batchStatus([...ids], status)
    if (result.success) {
      await refreshListAndGroups()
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
    filterGroup,
    filterTagIds,
    filterKeyword,
    filterDateFrom,
    filterDateTo,
    groups,
    fetchList,
    fetchGroups,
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
