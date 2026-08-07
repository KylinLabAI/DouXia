<template>
  <div class="smart-cleanup">
    <div class="header">
      <h3>{{ $t('cleanup.title') }}</h3>
      <el-button type="primary" @click="fetchSuggestions" :loading="loading">
        {{ $t('cleanup.getAdvice') }}
      </el-button>
    </div>

    <el-alert
      v-if="!suggestions.length && !loading"
      :title="$t('cleanup.hint')"
      type="info"
      show-icon
      :closable="false"
    />

    <div v-if="suggestions.length > 0" class="suggestions">
      <el-card
        v-for="(sug, idx) in suggestions"
        :key="idx"
        class="suggestion-card"
        shadow="never"
      >
        <div class="sug-header">
          <el-tag :type="actionType(sug.action)" size="small">{{ actionLabel(sug.action) }}</el-tag>
          <span class="sug-reason">{{ sug.reason }}</span>
        </div>
        <div class="sug-convs">
          <div v-for="conv in sug.conversations" :key="conv.id" class="sug-conv-item"
            @click="$router.push(`/manage/detail/${conv.id}`)">
            <span class="conv-title">{{ conv.title || $t('conversation.untitled') }}</span>
            <span class="conv-meta">{{ conv.message_count }} {{ $t('conversation.messages') }}</span>
          </div>
        </div>
        <div class="sug-actions">
          <el-button size="small" @click="applySuggestion(sug)">{{ $t('cleanup.apply') }}</el-button>
          <el-button size="small" text @click="ignoreSuggestion(idx)">{{ $t('cleanup.ignore') }}</el-button>
        </div>
      </el-card>
    </div>
  </div>
</template>

<script lang="ts">
import * as L from "../../../shared/logger";
import { ref } from 'vue'

interface CleanupConversation {
  id: string
  title: string
  message_count: number
  vendor?: string | null
  vendor_id?: string | null
}

interface CleanupSuggestion {
  action: string
  conversation_ids: string[]
  reason: string
  conversations: CleanupConversation[]
}

// Module-level state: survives navigation but not app restart
const suggestions = ref<CleanupSuggestion[]>([])
const loading = ref(false)
</script>

<script setup lang="ts">
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'

const { t } = useI18n()

async function fetchSuggestions() {
  loading.value = true
  try {
    const result = await window.api.ai.suggestCleanup()
    if (result.success) {
      const rawSuggestions = result.data.suggestions || []
      // Enrich suggestions that don't already have conversations data
      for (const sug of rawSuggestions) {
        if (sug.conversations && sug.conversations.length > 0) continue
        const convs: CleanupConversation[] = []
        for (const id of (sug.conversation_ids || [])) {
          try {
            const r = await window.api.conversations.get(id)
            if (r.success) {
              convs.push({ id, title: r.data.title, message_count: r.data.message_count })
            } else {
              convs.push({ id, title: id, message_count: 0 })
            }
          } catch {
            convs.push({ id, title: id, message_count: 0 })
          }
        }
        sug.conversations = convs
      }
      suggestions.value = rawSuggestions
      if (suggestions.value.length === 0) {
        ElMessage.info(t('cleanup.noSuggestions'))
      }
    } else {
      ElMessage.warning(result.error?.message || t('cleanup.getFailed'))
    }
  } finally {
    loading.value = false
  }
}

async function applySuggestion(sug: CleanupSuggestion) {
  try {
    // toRaw: Vue reactive Proxy can't be structured-cloned over IPC
    const ids = [...(sug.conversation_ids || [])]
    if (ids.length === 0) {
      ElMessage.warning('没有关联的对话')
      return
    }
    // Call IPC directly instead of store.batchDelete to avoid store side effects
    let result
    switch (sug.action) {
      case 'archive':
        result = await window.api.conversations.batchArchive(ids)
        break
      default:
        result = await window.api.conversations.batchDelete(ids)
    }
    if (result.success) {
      // Sync-delete from vendor platforms (best-effort)
      const vendorGroups = new Map<string, string[]>()
      for (const conv of (sug.conversations || [])) {
        if (conv.vendor && conv.vendor_id) {
          const ids = vendorGroups.get(conv.vendor) || []
          ids.push(conv.vendor_id)
          vendorGroups.set(conv.vendor, ids)
        }
      }
      for (const [vendor, vendorIds] of vendorGroups) {
        try {
          await window.api.vendor.syncDelete(vendor, vendorIds)
        } catch (err) {
          L.clogWarn("renderer", `[cleanup] vendor sync-delete failed for ${vendor}:`, err)
        }
      }
      ElMessage.success(t('cleanup.applied'))
      suggestions.value = suggestions.value.filter((s) => s !== sug)
    } else {
      ElMessage.error(t('cleanup.applyFailed') + ': ' + (result.error?.message || '未知错误'))
    }
  } catch (err: any) {
    L.clogError("renderer", 'applySuggestion error:', err)
    ElMessage.error(t('cleanup.applyFailed') + ': ' + (err.message || String(err)))
  }
}

function ignoreSuggestion(idx: number) {
  suggestions.value.splice(idx, 1)
}

function actionLabel(action: string): string {
  const map: Record<string, string> = {
    delete: t('cleanup.suggestDelete'),
    archive: t('cleanup.suggestArchive'),
    merge: t('cleanup.suggestMerge')
  }
  return map[action] || action
}

function actionType(action: string): '' | 'success' | 'warning' | 'danger' | 'info' {
  const map: Record<string, '' | 'success' | 'warning' | 'danger' | 'info'> = {
    delete: 'danger',
    archive: 'warning',
    merge: 'info'
  }
  return map[action] || ''
}
</script>

<style scoped>
.smart-cleanup {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.suggestions {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.suggestion-card {
  border-left: 3px solid #e6a23c;
}

.sug-header {
  display: flex;
  align-items: center;
  gap: 8px;
  margin-bottom: 8px;
}

.sug-reason {
  font-size: 14px;
  color: #303133;
}

.sug-convs {
  margin-bottom: 8px;
}

.sug-conv-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 6px 10px;
  border-radius: 4px;
  cursor: pointer;
  transition: background 0.2s;
}

.sug-conv-item:hover {
  background: #f5f7fa;
}

.conv-title {
  font-size: 13px;
  color: #303133;
  flex: 1;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}

.conv-meta {
  font-size: 12px;
  color: #c0c4cc;
  margin-left: 12px;
  white-space: nowrap;
}

.sug-actions {
  display: flex;
  gap: 8px;
}
</style>
