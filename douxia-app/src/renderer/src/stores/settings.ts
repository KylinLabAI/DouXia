import { defineStore } from 'pinia'
import { ref } from 'vue'

// AI profile draft shape edited by the settings UI. The API key lives in
// KylinKeystore — the renderer only ever holds `hasKey` markers and an
// unsaved draft key that exists solely for the current save/test action.
export interface AiProfileDraft {
  name: string
  agent: string
  useByok: boolean
  provider: string
  baseUrl: string
  model: string
}

export interface AiProfileRow extends AiProfileDraft {
  hasKey: boolean
}

export interface DiscoveredAgent {
  tool: string
  available: boolean
  compatible: boolean
  version: string
  reason: string
}

export const useSettingsStore = defineStore('settings', () => {
  // ─── AI profiles (TODO-043) ────────────────────────────────────────────
  const profiles = ref<AiProfileRow[]>([])
  const activeProfile = ref<string | null>(null)
  const migrationError = ref<string>('')
  // ZhiXia discovery: agents for the agent picker; failure is surfaced as
  // unavailable/unknown — never an empty list pretending "no agents".
  const discovery = ref<{ ok: boolean; agents: DiscoveredAgent[]; reason: string }>({ ok: false, agents: [], reason: '' })
  const discoveryLoading = ref(false)
  // Draft being edited. Empty name = new profile (created on save).
  const draft = ref<AiProfileDraft>({ name: '', agent: '', useByok: false, provider: 'openai-compatible', baseUrl: '', model: '' })
  // Unsaved draft key (test/save only — never persisted by the renderer).
  const draftKey = ref<string>('')
  // When true, saving keeps the already-staged key instead of the typed one.
  const keepStoredKey = ref(false)
  const savingAi = ref(false)
  const testingAi = ref(false)

  const autoCapture = ref<boolean>(false)
  const loading = ref(false)

  // Knowledge notes (Phase 1)
  const noteLocalFolder = ref<string>('')
  const noteRepoUrl = ref<string>('')
  const noteDefaultFormat = ref<string>('auto')
  const noteGitAutoPush = ref<boolean>(false)
  const noteSubdirByTopic = ref<boolean>(true)

  function applyProfiles(data: { profiles: AiProfileRow[]; activeProfile: string | null }) {
    profiles.value = data.profiles || []
    activeProfile.value = data.activeProfile
  }

  async function loadSettings() {
    loading.value = true
    try {
      const result = await window.api.settings.getAll()
      if (result.success) {
        autoCapture.value = result.data.auto_capture === 'true'
      }
      // First load runs the fail-closed profile migration in the main process.
      const ai = await window.api.settings.getAiProfiles()
      if (ai.success) {
        migrationError.value = ''
        applyProfiles(ai.data)
        const current = profiles.value.find((p) => p.name === activeProfile.value)
        if (current) loadProfileIntoDraft(current)
      } else {
        migrationError.value = ai.error?.message || 'AI 配置迁移失败'
      }
      await refreshDiscovery()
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
  }

  async function refreshDiscovery() {
    discoveryLoading.value = true
    try {
      const res = await window.api.settings.zhixiaDiscover()
      if (res.success && res.data?.ok) {
        discovery.value = { ok: true, agents: res.data.agents || [], reason: '' }
      } else {
        const reason = res.data?.reason || res.error?.message || ''
        discovery.value = { ok: false, agents: [], reason }
      }
    } finally {
      discoveryLoading.value = false
    }
  }

  async function refreshModels(agent: string): Promise<{ ok: boolean; models: string[]; reason: string }> {
    if (!agent) return { ok: false, models: [], reason: '' }
    const res = await window.api.settings.zhixiaModels(agent)
    if (res.success && res.data?.ok) {
      return { ok: true, models: res.data.models || [], reason: '' }
    }
    return { ok: false, models: [], reason: res.data?.reason || res.error?.message || '' }
  }

  /** Load an existing profile into the editable draft (key stays stored). */
  function loadProfileIntoDraft(p: AiProfileRow) {
    draft.value = { name: p.name, agent: p.agent, useByok: p.useByok, provider: p.provider || 'openai-compatible', baseUrl: p.baseUrl, model: p.model }
    draftKey.value = ''
    keepStoredKey.value = p.hasKey
  }

  function startNewProfile() {
    draft.value = { name: '', agent: '', useByok: false, provider: 'openai-compatible', baseUrl: '', model: '' }
    draftKey.value = ''
    keepStoredKey.value = false
  }

  /** Whether a key is usable for save/test: a typed draft key or an
   * already-staged key (marker only — the value never reaches the renderer). */
  function hasUsableKey(): boolean {
    return !!draftKey.value.trim() || keepStoredKey.value
  }

  async function saveAiProfile(confirmKeyOverwrite = false): Promise<{ success: boolean; message?: string; needsKeyOverwriteConfirm?: boolean }> {
    savingAi.value = true
    try {
      const res = await window.api.settings.saveAiProfile(
        {
          name: draft.value.name,
          agent: draft.value.agent,
          useByok: draft.value.useByok,
          provider: draft.value.provider,
          baseUrl: draft.value.baseUrl,
          model: draft.value.model
        },
        draftKey.value.trim() || null,
        confirmKeyOverwrite
      )
      if (!res.success) {
        return {
          success: false,
          needsKeyOverwriteConfirm: res.error?.code === 'AI_PROFILE_KEY_OVERWRITE',
          message: res.error?.message || '保存失败'
        }
      }
      applyProfiles(res.data)
      const saved = profiles.value.find((p) => p.name === draft.value.name.trim())
      if (saved) loadProfileIntoDraft(saved)
      return { success: true }
    } finally {
      savingAi.value = false
    }
  }

  async function saveAiProfileAs(newName: string, confirmKeyOverwrite = false): Promise<{ success: boolean; message?: string; needsKeyOverwriteConfirm?: boolean }> {
    savingAi.value = true
    try {
      const res = await window.api.settings.saveAiProfile(
        {
          name: newName,
          agent: draft.value.agent,
          useByok: draft.value.useByok,
          provider: draft.value.provider,
          baseUrl: draft.value.baseUrl,
          model: draft.value.model
        },
        draftKey.value.trim() || null,
        confirmKeyOverwrite
      )
      if (!res.success) {
        return {
          success: false,
          needsKeyOverwriteConfirm: res.error?.code === 'AI_PROFILE_KEY_OVERWRITE',
          message: res.error?.message || '保存失败'
        }
      }
      applyProfiles(res.data)
      const saved = profiles.value.find((p) => p.name === newName.trim())
      if (saved) loadProfileIntoDraft(saved)
      return { success: true }
    } finally {
      savingAi.value = false
    }
  }

  async function activateProfile(name: string): Promise<{ success: boolean; message?: string }> {
    const res = await window.api.settings.switchAiProfile(name)
    if (!res.success) return { success: false, message: res.error?.message || '切换失败' }
    applyProfiles(res.data)
    return { success: true }
  }

  async function removeProfile(name: string): Promise<{ success: boolean; message?: string }> {
    const res = await window.api.settings.deleteAiProfile(name)
    if (!res.success) return { success: false, message: res.error?.message || '删除失败' }
    applyProfiles(res.data)
    if (draft.value.name === name) startNewProfile()
    return { success: true }
  }

  async function testAiConnection(): Promise<{ success: boolean; message: string }> {
    testingAi.value = true
    try {
      const res = await window.api.settings.testAiConnection(
        {
          agent: draft.value.agent,
          useByok: draft.value.useByok,
          provider: draft.value.provider,
          baseUrl: draft.value.baseUrl,
          model: draft.value.model
        },
        draftKey.value.trim() || undefined
      )
      // The IPC wrapper returns { success, data: { success, message } }.
      // `res.success` is the transport flag; the actual verdict lives in `res.data`.
      const result = res && res.data ? res.data : res
      return { success: !!result?.success, message: result?.message || '' }
    } finally {
      testingAi.value = false
    }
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

  return {
    profiles,
    activeProfile,
    migrationError,
    discovery,
    discoveryLoading,
    draft,
    draftKey,
    keepStoredKey,
    savingAi,
    testingAi,
    autoCapture,
    loading,
    noteLocalFolder,
    noteRepoUrl,
    noteDefaultFormat,
    noteGitAutoPush,
    noteSubdirByTopic,
    loadSettings,
    refreshDiscovery,
    refreshModels,
    loadProfileIntoDraft,
    startNewProfile,
    hasUsableKey,
    saveAiProfile,
    saveAiProfileAs,
    activateProfile,
    removeProfile,
    testAiConnection,
    loadNoteSettings,
    saveNoteSettings
  }
})
