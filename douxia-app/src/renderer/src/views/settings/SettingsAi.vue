<template>
  <el-card shadow="never" class="settings-section">
    <template #header>{{ $t('settings.aiProfile') }}</template>

    <!-- Migration failure: the old config is intact; tell the user what to do. -->
    <el-alert
      v-if="settingsStore.migrationError"
      type="error"
      :title="$t('settings.aiMigrationFailed', { msg: settingsStore.migrationError })"
      :closable="false"
      class="ai-alert"
    />

    <!-- Discovery failure: unknown ≠ empty. Never show "no agents". -->
    <el-alert
      v-if="!settingsStore.discovery.ok"
      type="warning"
      :title="$t('settings.aiAgentUnavailable')"
      :closable="false"
      class="ai-alert"
    >
      <el-button size="small" data-testid="ai-discovery-retry" @click="settingsStore.refreshDiscovery()">
        {{ $t('settings.aiDiscoveryRetry') }}
      </el-button>
    </el-alert>

    <el-form label-width="120px">
      <el-form-item :label="$t('settings.aiProfileSelect')">
        <el-select
          id="ai-profile-select"
          v-model="editingName"
          :placeholder="$t('settings.aiProfileSelect')"
          style="max-width: 400px"
          @change="onProfileSelected"
        >
          <el-option
            v-for="p in settingsStore.profiles"
            :key="p.name"
            :label="`${p.hasKey ? $t('settings.aiProfileHasData') + ' ' : ''}${p.name}${p.name === settingsStore.activeProfile ? '（' + $t('settings.aiProfileActive') + '）' : ''}`"
            :value="p.name"
          />
        </el-select>
        <el-button id="ai-profile-new" class="ml8" @click="onNewProfile">{{ $t('settings.aiProfileNew') }}</el-button>
      </el-form-item>

      <el-form-item :label="$t('settings.aiProfileName')">
        <el-input
          id="ai-profile-name"
          v-model="settingsStore.draft.name"
          :placeholder="$t('settings.aiProfileNamePlaceholder')"
          style="max-width: 400px"
        />
      </el-form-item>

      <el-form-item :label="$t('settings.aiAgent')">
        <el-select
          id="ai-agent-select"
          v-model="settingsStore.draft.agent"
          :placeholder="$t('settings.aiAgentPlaceholder')"
          :disabled="!settingsStore.discovery.ok"
          style="max-width: 400px"
          @change="onAgentChange"
        >
          <el-option
            v-for="a in selectableAgents"
            :key="a.tool"
            :label="agentLabel(a)"
            :value="a.tool"
            :disabled="!a.available || !a.compatible"
          />
        </el-select>
        <span v-if="isBuiltinAgent" class="ai-hint">{{ $t('settings.aiByokTip') }}</span>
      </el-form-item>

      <!-- BYOK toggle: external agents only; built-in zhixia is always BYOK. -->
      <el-form-item v-if="!isBuiltinAgent && settingsStore.draft.agent" :label="$t('settings.aiByok')">
        <el-switch
          id="ai-byok-switch"
          v-model="settingsStore.draft.useByok"
        />
        <span class="ai-hint">{{ $t('settings.aiByokTip') }}</span>
      </el-form-item>

      <!-- Provider: built-in agent only. -->
      <el-form-item v-if="isBuiltinAgent" :label="$t('settings.aiProviderField')">
        <el-select id="ai-provider-select" v-model="settingsStore.draft.provider" style="max-width: 400px">
          <el-option :label="$t('settings.openaiCompatible')" value="openai-compatible" />
          <el-option :label="$t('settings.anthropic')" value="anthropic" />
        </el-select>
      </el-form-item>

      <!-- Base URL / API Key: BYOK profiles only (built-in is always BYOK). -->
      <el-form-item v-if="showByokFields" :label="$t('settings.baseUrl')">
        <el-input
          id="ai-baseurl-input"
          v-model="settingsStore.draft.baseUrl"
          :placeholder="$t('settings.baseUrlPlaceholder')"
          style="max-width: 400px"
        />
      </el-form-item>
      <el-form-item v-if="showByokFields" :label="$t('settings.apiKey')">
        <el-input
          id="ai-apikey-input"
          v-model="settingsStore.draftKey"
          type="password"
          show-password
          :placeholder="editingHasStoredKey ? $t('settings.aiKeyStored') : $t('settings.apiKeyPlaceholder')"
          style="max-width: 400px"
        />
      </el-form-item>

      <el-form-item :label="$t('settings.model')">
        <el-input
          id="ai-model-input"
          v-model="settingsStore.draft.model"
          :placeholder="modelPlaceholder"
          style="max-width: 400px"
        />
      </el-form-item>

      <el-form-item>
        <el-button
          id="ai-profile-save"
          type="primary"
          :loading="settingsStore.savingAi"
          @click="onSave"
        >{{ $t('settings.aiProfileSave') }}</el-button>
        <el-button id="ai-profile-save-as" :disabled="!canSaveAs" @click="onSaveAsStart">{{ $t('settings.aiProfileSaveAs') }}</el-button>
        <el-button
          id="ai-profile-set-active"
          :disabled="!canSetActive"
          @click="onSetActive"
        >{{ $t('settings.aiProfileSetActive') }}</el-button>
        <el-button
          id="ai-profile-delete"
          type="danger"
          plain
          :disabled="!canDelete"
          @click="onDeleteStart"
        >{{ $t('settings.aiProfileDelete') }}</el-button>
        <el-button
          id="ai-profile-test"
          :loading="settingsStore.testingAi"
          @click="onTestConnection"
        >{{ $t('settings.testConnection') }}</el-button>
      </el-form-item>

      <!-- Two-step confirmation rows (rendered once, inline). -->
      <el-form-item v-if="saveAsOpen">
        <el-input
          id="ai-save-as-name"
          v-model="saveAsName"
          :placeholder="$t('settings.aiProfileSaveAsName')"
          style="max-width: 260px"
        />
        <el-button id="ai-save-as-confirm" type="primary" class="ml8" @click="onSaveAsConfirm">
          {{ saveAsOverwrite ? $t('settings.aiProfileSaveAsOverwrite') : $t('settings.aiProfileSaveAsConfirm') }}
        </el-button>
        <el-button @click="saveAsOpen = false">{{ $t('settings.off') }}</el-button>
      </el-form-item>
      <el-form-item v-if="deleteArmed">
        <span class="ai-hint">{{ $t('settings.aiProfileDeleteConfirm') }}</span>
        <el-button id="ai-delete-confirm" type="danger" class="ml8" @click="onDeleteConfirm">
          {{ $t('settings.aiProfileDeleteYes') }}
        </el-button>
        <el-button @click="deleteArmed = false">{{ $t('settings.off') }}</el-button>
      </el-form-item>
    </el-form>
  </el-card>

  <el-card shadow="never" class="settings-section">
    <template #header>{{ $t('settings.platformManagement') }}</template>
    <el-form label-width="120px">
      <el-form-item v-for="vendor in allVendors" :key="vendor.name" :label="vendor.displayName">
        <el-switch
          :model-value="vendor.enabled"
          @change="(val: boolean) => toggleVendor(vendor.name, val)"
          :active-text="$t('settings.enable')"
          :inactive-text="$t('settings.disable')"
        />
      </el-form-item>
    </el-form>
  </el-card>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '@/stores/settings'

const settingsStore = useSettingsStore()
const { t } = useI18n()

const allVendors = ref<{ name: string; displayName: string; enabled: boolean }[]>([])

// Which saved profile is loaded into the draft ('' = creating a new one).
const editingName = ref('')
// Two-step confirmation state (first click only arms the action).
const deleteArmed = ref(false)
const saveAsOpen = ref(false)
const saveAsName = ref('')

const isBuiltinAgent = computed(() => settingsStore.draft.agent === 'zhixia')
const showByokFields = computed(() => settingsStore.draft.agent !== '' && (isBuiltinAgent.value || settingsStore.draft.useByok))
const editingHasStoredKey = computed(() => {
  const p = settingsStore.profiles.find((x) => x.name === editingName.value)
  return !!p?.hasKey
})

const selectableAgents = computed(() => settingsStore.discovery.agents)

function agentLabel(a: { tool: string; available: boolean; compatible: boolean; version: string; reason: string }): string {
  const state = !a.available || !a.compatible ? '（不可用）' : ''
  return `${a.tool}${a.version ? ' v' + a.version : ''}${state}`
}

const modelPlaceholder = computed(() => {
  return isBuiltinAgent.value ? '模型 ID（必填）' : '留空使用 Agent 默认模型'
})

function onProfileSelected(name: string) {
  const p = settingsStore.profiles.find((x) => x.name === name)
  if (!p) return
  settingsStore.loadProfileIntoDraft(p)
  deleteArmed.value = false
  saveAsOpen.value = false
}

function onNewProfile() {
  editingName.value = ''
  settingsStore.startNewProfile()
  deleteArmed.value = false
  saveAsOpen.value = false
}

function onAgentChange() {
  // Switching agents invalidates any staged key of the previous agent: the
  // draft key is cleared and save validation re-runs for the new agent.
  settingsStore.draftKey = ''
}

/**
 * Two-step key-overwrite confirmation: saving a new key replaces the single
 * per-agent keystore entry used by every profile of that agent — the main
 * process refuses the first attempt and the user must confirm explicitly.
 */
async function confirmKeyOverwrite(message: string): Promise<boolean> {
  try {
    await ElMessageBox.confirm(message, t('settings.aiProfile'), {
      type: 'warning',
      confirmButtonText: '继续保存',
      cancelButtonText: '取消'
    })
    return true
  } catch {
    return false
  }
}

async function onSave() {
  let res = await settingsStore.saveAiProfile()
  if (res.needsKeyOverwriteConfirm && res.message) {
    if (!(await confirmKeyOverwrite(res.message))) return
    res = await settingsStore.saveAiProfile(true)
  }
  if (!res.success) {
    ElMessage.error(res.message || t('settings.connectionFailed'))
    return
  }
  editingName.value = settingsStore.draft.name.trim()
  ElMessage.success(t('settings.aiProfileSaved'))
}

const canSaveAs = computed(() => !!settingsStore.draft.agent)

// Save-as over an existing name is destructive → two-step confirm copy changes.
const saveAsOverwrite = computed(() => settingsStore.profiles.some((p) => p.name === saveAsName.value.trim()))

function onSaveAsStart() {
  saveAsName.value = ''
  saveAsOpen.value = true
}

async function onSaveAsConfirm() {
  const name = saveAsName.value.trim()
  if (!name) {
    ElMessage.error(t('settings.aiProfileNamePlaceholder'))
    return
  }
  let res = await settingsStore.saveAiProfileAs(name)
  if (res.needsKeyOverwriteConfirm && res.message) {
    if (!(await confirmKeyOverwrite(res.message))) return
    res = await settingsStore.saveAiProfileAs(name, true)
  }
  if (!res.success) {
    ElMessage.error(res.message || t('settings.connectionFailed'))
    return
  }
  editingName.value = name
  saveAsOpen.value = false
  ElMessage.success(t('settings.aiProfileSaved'))
}

const canSetActive = computed(() => {
  const name = editingName.value
  return !!name && settingsStore.profiles.some((p) => p.name === name) && name !== settingsStore.activeProfile
})

async function onSetActive() {
  const res = await settingsStore.activateProfile(editingName.value)
  if (!res.success) {
    ElMessage.error(res.message || t('settings.connectionFailed'))
    return
  }
  ElMessage.success(t('settings.aiProfileSwitched'))
}

const canDelete = computed(() => {
  const name = editingName.value
  // Keep at least one profile so the active setup is always representable.
  return !!name && settingsStore.profiles.some((p) => p.name === name) && settingsStore.profiles.length > 1
})

function onDeleteStart() {
  deleteArmed.value = true
}

async function onDeleteConfirm() {
  const res = await settingsStore.removeProfile(editingName.value)
  deleteArmed.value = false
  if (!res.success) {
    ElMessage.error(res.message || t('settings.connectionFailed'))
    return
  }
  editingName.value = ''
  ElMessage.success(t('settings.aiProfileDeleted'))
}

async function onTestConnection() {
  const res = await settingsStore.testAiConnection()
  // The main process returns a real one-turn probe verdict with fixed copy.
  if (res.success) {
    ElMessage.success(res.message || t('settings.connectionSuccess'))
  } else {
    ElMessage.error(res.message || t('settings.connectionFailed'))
  }
}

async function loadVendors() {
  const result = await window.api.vendor.list()
  if (result.success) {
    allVendors.value = result.data
  }
}

async function toggleVendor(name: string, enabled: boolean) {
  await window.api.vendor.setEnabled(name, enabled)
  const v = allVendors.value.find((v) => v.name === name)
  if (v) v.enabled = enabled
  ElMessage.success(`${v?.displayName || name} ${enabled ? t('settings.enable') : t('settings.disable')}`)
}

onMounted(() => {
  loadVendors()
})
</script>

<style scoped>
.ml8 {
  margin-left: 8px;
}
.ai-alert {
  margin-bottom: 12px;
}
.ai-hint {
  margin-left: 8px;
  color: #909399;
  font-size: 12px;
}
</style>
