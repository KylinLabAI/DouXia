import { defineStore } from 'pinia'
import { ref, computed } from 'vue'

// Plan §12 状态 store — has-doc-map / outdated / generating / progress / error.
// A single idempotent `notes:on-progress` listener feeds generating+progress;
// views call refreshDocMap/beginRun/endRun to drive the rest.

export interface NoteProgressEvent {
  phase: 'merge' | 'ai' | 'write' | 'git'
  ids: string[]
  done: number
  total: number
  label: string
}

export const useNotesStore = defineStore('notes', () => {
  const hasDocMap = ref<Record<string, number>>({})
  const outdatedMap = ref<Record<string, boolean>>({})
  const generatingMap = ref<Record<string, boolean>>({})
  const progress = ref<NoteProgressEvent | null>(null)
  const errorMap = ref<Record<string, string>>({})

  const generatingAny = computed(() => Object.keys(generatingMap.value).length > 0)

  let listening = false
  function ensureListener(): void {
    if (listening) return
    listening = true
    window.api.notes.onProgress((ev: NoteProgressEvent) => applyProgress(ev))
  }

  function applyProgress(ev: NoteProgressEvent): void {
    if (!ev || !Array.isArray(ev.ids)) return
    for (const id of ev.ids) generatingMap.value[id] = true
    progress.value = ev
  }

  /** Refresh badges for these conversations (count map + outdated map). */
  async function refreshDocMap(ids?: string[]): Promise<void> {
    const list = [...new Set((ids || []).filter((x): x is string => typeof x === 'string'))]
    if (list.length === 0) return
    ensureListener()
    try {
      const [counts, outdated] = await Promise.all([
        window.api.notes.hasDocMap(list),
        window.api.notes.outdatedMap(list)
      ])
      // Both maps OMIT false/zero ids — re-resolve the requested set fully so a
      // deleted note or a re-generated (no-longer-outdated) one drops its stale entry.
      if (counts.success && counts.data) {
        const next: Record<string, number> = { ...hasDocMap.value }
        for (const id of list) delete next[id]
        hasDocMap.value = { ...next, ...counts.data }
      }
      if (outdated.success && outdated.data) {
        const next: Record<string, boolean> = { ...outdatedMap.value }
        for (const id of list) delete next[id]
        outdatedMap.value = { ...next, ...outdated.data }
      }
    } catch {
      // best-effort — badges refresh on the next change
    }
  }

  /** Generation started (optimistic: covers the gap until the first event). */
  function beginRun(ids: string[]): void {
    ensureListener()
    const list = [...new Set(ids)]
    for (const id of list) generatingMap.value[id] = true
    progress.value = { phase: 'merge', ids: list, done: 0, total: list.length || 1, label: '' }
  }

  /** Generation settled — drop ids (all when omitted) and clear idle progress. */
  function endRun(ids?: string[]): void {
    if (!ids) {
      generatingMap.value = {}
    } else {
      for (const id of [...new Set(ids)]) delete generatingMap.value[id]
    }
    if (Object.keys(generatingMap.value).length === 0) progress.value = null
  }

  function markError(id: string, message: string): void {
    errorMap.value[id] = message
  }

  function clearError(ids?: string[]): void {
    if (!ids) {
      errorMap.value = {}
      return
    }
    for (const id of [...new Set(ids)]) delete errorMap.value[id]
  }

  return {
    hasDocMap,
    outdatedMap,
    generatingMap,
    generatingAny,
    progress,
    errorMap,
    ensureListener,
    applyProgress,
    refreshDocMap,
    beginRun,
    endRun,
    markError,
    clearError
  }
})
