<template>
  <div class="settings-page">
    <h3>{{ $t('settings.title') }}</h3>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.aiEngine') }}</template>
      <el-form label-width="120px" :model="settingsStore">
        <el-form-item :label="$t('settings.aiProvider')">
          <el-radio-group v-model="settingsStore.aiProvider">
            <el-radio value="doubao">{{ $t('settings.doubao') }}</el-radio>
            <el-radio value="qwen">{{ $t('settings.qwen') }}</el-radio>
          </el-radio-group>
        </el-form-item>
        <el-form-item :label="$t('settings.apiKey')">
          <el-input
            v-model="settingsStore.aiApiKey"
            type="password"
            show-password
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
      <template #header>{{ $t('settings.dataManagement') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.storagePath')">
          <div class="db-path-row">
            <el-input :model-value="dbPath" readonly style="max-width: 400px" />
            <el-button @click="changeDbPath">{{ $t('settings.changePath') }}</el-button>
          </div>
          <div class="tip">{{ $t('settings.changePathTip') }}</div>
        </el-form-item>
        <el-form-item :label="$t('settings.dbInfo')">
          <div v-if="dbStats" class="db-stats">
            <span>{{ $t('settings.conversations', { count: dbStats.conversations }) }}</span>
            <span>{{ $t('settings.messages', { count: dbStats.messages }) }}</span>
            <span>{{ $t('settings.tagsCount', { count: dbStats.tags }) }}</span>
            <span>{{ $t('settings.cardsCount', { count: dbStats.cards }) }}</span>
          </div>
        </el-form-item>
        <el-form-item>
          <el-button @click="handleBackup">{{ $t('settings.backup') }}</el-button>
          <el-button @click="handleRestore">{{ $t('settings.restore') }}</el-button>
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

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.captureSettings') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.autoCapture')">
          <el-switch
            v-model="settingsStore.autoCapture"
            :active-text="$t('settings.on')"
            :inactive-text="$t('settings.off')"
          />
          <span class="tip">{{ $t('settings.autoCaptureTip') }}</span>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" @click="saveCaptureSettings">{{ $t('settings.save') }}</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.exportSettings') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.defaultExportDir')">
          <div class="db-path-row">
            <el-input :model-value="exportDefaultDir" readonly :placeholder="$t('settings.defaultExportDirPlaceholder')" style="max-width: 400px" />
            <el-button @click="changeExportDir">{{ $t('settings.selectDir') }}</el-button>
            <el-button v-if="exportDefaultDir" @click="clearExportDir" type="danger" plain>{{ $t('settings.clearDir') }}</el-button>
          </div>
          <div class="tip">{{ $t('settings.exportDirTip') }}</div>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.lanShare') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.shareStatus')">
          <el-switch
            :model-value="shareRunning"
            @change="toggleShare"
            :active-text="$t('settings.shareOn')"
            :inactive-text="$t('settings.shareOff')"
          />
        </el-form-item>
        <el-form-item v-if="shareRunning && shareUrl" :label="$t('settings.shareLink')">
          <el-input :model-value="shareUrl" readonly style="max-width: 360px">
            <template #append>
              <el-button @click="copyShareUrl">{{ $t('settings.copy') }}</el-button>
            </template>
          </el-input>
          <div class="tip">{{ $t('settings.shareTip') }}</div>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.languageSettings') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.language')">
          <el-radio-group :model-value="currentLocale" @change="changeLanguage">
            <el-radio value="zh-CN">中文</el-radio>
            <el-radio value="en">English</el-radio>
          </el-radio-group>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.about') }}</template>
      <el-descriptions :column="1" border size="small">
        <el-descriptions-item :label="$t('settings.appName')">{{ $t('app.name') }}</el-descriptions-item>
        <el-descriptions-item :label="$t('settings.version')">0.1.0</el-descriptions-item>
        <el-descriptions-item :label="$t('settings.framework')">Electron + Vue 3</el-descriptions-item>
      </el-descriptions>
    </el-card>

    <el-card shadow="never" class="settings-section" style="border: 2px dashed #409EFF">
      <template #header>
        <span style="font-weight: bold; color: #409EFF">🔧 Debug Tools</span>
      </template>
      <el-form label-width="120px">
        <el-form-item label="DevTools">
          <el-button type="primary" @click="openDevTools">Open Main DevTools</el-button>
          <el-button type="success" @click="openYuanbaoDevTools">Open Yuanbao DevTools</el-button>
          <span class="tip" style="margin-left: 12px">Yuanbao DevTools 可看到 preload 的 console.log 日志</span>
        </el-form-item>
        <el-form-item label="Yuanbao DOM">
          <el-button type="warning" @click="inspectYuanbao" :loading="inspectingYuanbao">Inspect Yuanbao DOM</el-button>
          <span class="tip" style="margin-left: 12px">Dump 元宝页面 DOM 结构</span>
        </el-form-item>
        <el-form-item label="Deep Probe">
          <el-button type="danger" @click="deepProbeYuanbao" :loading="deepProbingYuanbao">Deep Probe Yuanbao</el-button>
          <span class="tip" style="margin-left: 12px">深度探测：对话列表结构 + React Fiber + 消息 DOM — 先点开一个已有对话再跑</span>
        </el-form-item>
        <el-form-item label="Dump Path" v-if="lastDumpPath">
          <el-input :model-value="lastDumpPath" readonly style="max-width: 500px" size="small" />
        </el-form-item>
      </el-form>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useSettingsStore } from '@/stores/settings'
import { useI18n } from 'vue-i18n'
import { setLocale, getLocale } from '@/i18n'

const settingsStore = useSettingsStore()
const { t } = useI18n()

const testing = ref(false)
const dbStats = ref<{ conversations: number; messages: number; tags: number; cards: number } | null>(null)
const dbPath = ref('')
const allVendors = ref<{ name: string; displayName: string; enabled: boolean }[]>([])
const shareRunning = ref(false)
const shareUrl = ref('')
const exportDefaultDir = ref('')
const currentLocale = ref(getLocale())
const inspectingYuanbao = ref(false)
const deepProbingYuanbao = ref(false)
const lastDumpPath = ref('')

async function openYuanbaoDevTools() {
  try {
    const r = await window.api.debug.openVendorDevTools('yuanbao')
    if (r.success) ElMessage.success('Yuanbao DevTools opened')
    else ElMessage.warning(r.error?.message || 'Failed')
  } catch (err: any) { ElMessage.error('Error: ' + err.message) }
}

async function openDevTools() {
  try {
    const result = await window.api.debug.openDevTools()
    if (result.success) {
      ElMessage.success('DevTools opened — check the new window')
    } else {
      ElMessage.warning(result.error?.message || 'Failed to open DevTools')
    }
  } catch (err: any) {
    ElMessage.error('Error: ' + err.message)
  }
}

async function inspectYuanbao() {
  inspectingYuanbao.value = true
  try {
    const result = await window.api.debug.inspectVendorDom('yuanbao')
    if (result.success) {
      lastDumpPath.value = result.data.savedTo
      ElMessage.success(`DOM dumped! File: ${result.data.savedTo}`)
      // Also log to console for easy inspection
      console.log('=== Yuanbao DOM Dump ===')
      console.log('Summary:', result.data.summary)
      console.log('Full data:', result.data.domInfo)
      console.log('Saved to:', result.data.savedTo)
      console.log('=== End DOM Dump ===')
    } else {
      ElMessage.warning(result.error?.message || 'Failed to inspect DOM')
    }
  } catch (err: any) {
    ElMessage.error('Error: ' + err.message)
  } finally {
    inspectingYuanbao.value = false
  }
}

async function deepProbeYuanbao() {
  deepProbingYuanbao.value = true
  try {
    const r = await window.api.debug.deepProbeVendor('yuanbao')
    if (r.success) {
      lastDumpPath.value = r.data.savedTo
      ElMessage.success(`Deep probe: ${r.data.savedTo}`)
      console.log('=== Yuanbao Deep Probe ===')
      console.log(JSON.stringify(r.data.probeResult, null, 2))
    } else { ElMessage.warning(r.error?.message || 'Failed') }
  } catch (err: any) { ElMessage.error('Error: ' + err.message) }
  finally { deepProbingYuanbao.value = false }
}

function changeLanguage(locale: string) {
  setLocale(locale)
  currentLocale.value = locale
  ElMessage.success(t('settings.languageSettings'))
  // Reload to apply Element Plus locale change
  setTimeout(() => window.location.reload(), 500)
}
async function testConnection() {
  testing.value = true
  try {
    const result = await settingsStore.testAiConnection()
    if (result.success) {
      ElMessage.success(t('settings.connectionSuccess'))
    } else {
      ElMessage.error(result.error?.message || t('settings.connectionFailed'))
    }
  } finally {
    testing.value = false
  }
}

async function saveAiSettings() {
  await settingsStore.saveSettings()
  ElMessage.success(t('settings.aiSaved'))
}

async function saveCaptureSettings() {
  await settingsStore.saveSettings()
  ElMessage.success(t('settings.captureSaved'))
}

async function loadExportDir() {
  const result = await window.api.export.getDefaultDir()
  if (result.success) {
    exportDefaultDir.value = result.data.path || ''
  }
}

async function changeExportDir() {
  const result = await window.api.export.setDefaultDir()
  if (result.success && result.data.changed) {
    exportDefaultDir.value = result.data.path
    ElMessage.success(t('settings.exportDirSet'))
  }
}

async function clearExportDir() {
  await window.api.export.clearDefaultDir()
  exportDefaultDir.value = ''
  ElMessage.success(t('settings.exportDirCleared'))
}

async function loadDbStats() {
  const result = await window.api.db.stats()
  if (result.success) {
    dbStats.value = result.data
  }
}

async function handleBackup() {
  const result = await window.api.db.backup()
  if (result.success) {
    ElMessage.success(t('settings.backupSuccess') + ': ' + result.data.path)
  }
}

async function handleRestore() {
  const result = await window.api.db.restore()
  if (result.success) {
    ElMessage.success(t('settings.restoreSuccess'))
  }
}

async function loadDbPath() {
  const result = await window.api.db.getPath()
  if (result.success) {
    dbPath.value = result.data.path
  }
}

async function changeDbPath() {
  const result = await window.api.db.setPath()
  if (result.success && result.data.changed) {
    dbPath.value = result.data.path
    ElMessage.success(t('settings.changePathTip'))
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

async function loadShareStatus() {
  const result = await window.api.share.status()
  if (result.success) {
    shareRunning.value = result.data.running
    shareUrl.value = result.data.url || ''
  }
}

async function toggleShare(val: boolean) {
  if (val) {
    const result = await window.api.share.start()
    if (result.success) {
      shareRunning.value = true
      shareUrl.value = result.data.url
      ElMessage.success(t('settings.shareOn'))
    }
  } else {
    await window.api.share.stop()
    shareRunning.value = false
    shareUrl.value = ''
    ElMessage.success(t('settings.shareOff'))
  }
}

function copyShareUrl() {
  navigator.clipboard.writeText(shareUrl.value)
  ElMessage.success(t('settings.copy'))
}

onMounted(() => {
  settingsStore.loadSettings()
  loadDbStats()
  loadDbPath()
  loadVendors()
  loadShareStatus()
  loadExportDir()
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

.db-stats {
  display: flex;
  gap: 16px;
  font-size: 13px;
  color: #606266;
}

.db-path-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.tip {
  margin-left: 12px;
  font-size: 12px;
  color: #909399;
}
</style>
