<template>
  <el-card shadow="never" class="settings-section">
    <template #header>{{ $t('settings.aiEngine') }}</template>
    <el-form label-width="120px" :model="settingsStore">
      <el-form-item :label="$t('settings.aiProvider')">
        <el-select
          v-model="settingsStore.aiProvider"
          @change="onProviderChange"
          style="max-width: 400px"
        >
          <el-option
            v-for="p in providerOptions"
            :key="p.value"
            :label="p.label"
            :value="p.value"
          />
        </el-select>
      </el-form-item>
      <el-form-item :label="$t('settings.baseUrl')">
        <el-input
          v-model="settingsStore.activeBaseUrl"
          :placeholder="$t('settings.baseUrlPlaceholder')"
          style="max-width: 400px"
        />
      </el-form-item>
      <el-form-item :label="$t('settings.model')">
        <el-input
          v-model="settingsStore.activeModel"
          :placeholder="modelPlaceholder"
          style="max-width: 400px"
        />
      </el-form-item>
      <el-form-item :label="$t('settings.apiKey')">
        <el-input
          v-model="settingsStore.activeApiKey"
          :placeholder="$t('settings.apiKeyPlaceholder')"
          style="max-width: 400px"
        />
      </el-form-item>
      <el-form-item>
        <el-button @click="testConnection" :loading="testing">{{ $t('settings.testConnection') }}</el-button>
        <el-button type="primary" @click="saveAiSettings">{{ $t('settings.save') }}</el-button>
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
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '@/stores/settings'

const settingsStore = useSettingsStore()
const { t } = useI18n()

const testing = ref(false)
const allVendors = ref<{ name: string; displayName: string; enabled: boolean }[]>([])

const providerOptions = computed(() => [
  { value: 'doubao', label: t('settings.doubao') },
  { value: 'qwen', label: t('settings.qwen') },
  { value: 'deepseek', label: t('settings.deepseek') },
  { value: 'openai', label: t('settings.openai') },
  { value: 'anthropic', label: t('settings.anthropic') }
])

// Placeholder for the Model field: show the provider's default model so the user
// knows what they get when they leave it blank (the field is user-overridable).
const modelPlaceholder = computed(() => {
  const d = settingsStore.providerDefaults[settingsStore.aiProvider]
  return d ? `默认: ${d.defaultModel}（可自定义）` : '默认模型（可自定义）'
})

function onProviderChange(provider: string) {
  // Switch the active provider; the store resets the editable field to reflect
  // the new provider's configured state (mask if configured, empty if not).
  settingsStore.setActiveProvider(provider)
}

async function testConnection() {
  testing.value = true
  try {
    const res = await settingsStore.testAiConnection()
    // The IPC wrapper returns { success, data: { success, message } }.
    // `res.success` is the transport flag; the actual test outcome lives in `res.data`.
    const result = res && res.data ? res.data : res
    if (result.success) {
      ElMessage.success(t('settings.connectionSuccess'))
    } else {
      ElMessage.error(result.message || t('settings.connectionFailed'))
    }
  } finally {
    testing.value = false
  }
}

async function saveAiSettings() {
  await settingsStore.saveSettings()
  ElMessage.success(t('settings.aiSaved'))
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
