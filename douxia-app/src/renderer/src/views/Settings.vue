<template>
  <div class="settings-page">
    <h3>{{ $t('settings.title') }}</h3>

    <el-alert
      v-if="secretWarning"
      :title="secretWarning"
      type="error"
      show-icon
      :closable="false"
      class="settings-section"
    />

    <el-tabs
      v-model="activeTab"
      class="settings-tabs"
    >
      <el-tab-pane
        name="ai"
        lazy
      >
        <template #label>
          <span data-testid="settings-tab-ai">{{ $t('settings.tabAi') }}</span>
        </template>
        <SettingsAi />
      </el-tab-pane>
      <el-tab-pane
        name="data"
        lazy
      >
        <template #label>
          <span data-testid="settings-tab-data">{{ $t('settings.tabData') }}</span>
        </template>
        <SettingsData />
      </el-tab-pane>
      <el-tab-pane
        name="knowledge"
        lazy
      >
        <template #label>
          <span data-testid="settings-tab-knowledge">{{ $t('settings.tabKnowledge') }}</span>
        </template>
        <SettingsKnowledge />
      </el-tab-pane>
      <el-tab-pane
        name="general"
        lazy
      >
        <template #label>
          <span data-testid="settings-tab-general">{{ $t('settings.tabGeneral') }}</span>
        </template>
        <SettingsGeneral />
      </el-tab-pane>
    </el-tabs>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, watch, onMounted } from 'vue'
import { useSettingsStore } from '@/stores/settings'
import SettingsAi from './settings/SettingsAi.vue'
import SettingsData from './settings/SettingsData.vue'
import SettingsKnowledge from './settings/SettingsKnowledge.vue'
import SettingsGeneral from './settings/SettingsGeneral.vue'

const settingsStore = useSettingsStore()

// ─── Active sub-tab (persisted) ────────────────────────────────────
// The language switch reloads the window (settings → 通用 → 语言设置), so the
// active group is kept in localStorage and restored on mount; otherwise the
// reload would always bounce the user back to the first group.
const TAB_STORAGE_KEY = 'douxia-settings-tab'
const TAB_NAMES = ['ai', 'data', 'knowledge', 'general'] as const
type SettingsTab = (typeof TAB_NAMES)[number]

function normalizeTab(value: string | null): SettingsTab {
  return (TAB_NAMES as readonly string[]).includes(value ?? '') ? (value as SettingsTab) : 'ai'
}

const activeTab = ref<SettingsTab>(normalizeTab(localStorage.getItem(TAB_STORAGE_KEY)))

watch(activeTab, (tab) => {
  localStorage.setItem(TAB_STORAGE_KEY, tab)
})

// ─── Secret-storage health (encryption-at-rest status) ─────────────
const secretHealth = ref<{ encryptionActive: boolean; decryptFailed: boolean } | null>(null)

const secretWarning = computed(() => {
  const h = secretHealth.value
  if (!h) return null
  if (h.decryptFailed) {
    return '安全警告：已保存的密钥当前无法解密（系统钥匙串缺失或已变更），请重新在「AI 引擎」中填写密钥。'
  }
  if (!h.encryptionActive) {
    return '安全警告：密钥未加密存储（明文）。请在系统中启用钥匙串（macOS 钥匙串 / Windows 凭据管理器 / Linux libsecret）以保护您的 API 密钥。'
  }
  return null
})

async function loadSecretHealth() {
  const result = await window.api.settings.secretHealth()
  if (result.success) secretHealth.value = result.data
}

onMounted(async () => {
  await settingsStore.loadSettings()
  // Run after loadSettings() so getAll()/decryptSecret has populated
  // getSecretStorageStatus().decryptFailed before we read the health signal.
  await loadSecretHealth()
})
</script>

<style scoped>
.settings-page {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 720px;
}

.settings-section {
  margin-top: 0;
}

/* Each group stacks its cards with the same rhythm the page used before. */
.settings-tabs :deep(.el-tab-pane) {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

/* Kept verbatim from the pre-sub-tab page: these provider-chip rules are no
   longer referenced by any template (they were already unused before this
   change) — not deleted here, only flagged. */
.provider-chips {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
}

.provider-chip {
  display: inline-flex;
  align-items: center;
  gap: 6px;
  padding: 4px 10px;
  border: 1px solid #dcdfe6;
  border-radius: 14px;
  font-size: 13px;
  color: #606266;
  cursor: pointer;
  user-select: none;
}

.provider-chip.active {
  border-color: #409eff;
  color: #409eff;
  background: #ecf5ff;
}

.chip-dot {
  font-size: 11px;
  padding: 0 6px;
  border-radius: 8px;
  line-height: 16px;
}

.chip-dot.configured {
  color: #67c23a;
  background: #f0f9eb;
}

.chip-dot.unset {
  color: #909399;
  background: #f4f4f5;
}
</style>
