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
      <template #header>{{ $t('settings.dataManagement') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.storagePath')">
          <div class="db-path-row">
            <el-input :model-value="dbPath" readonly style="max-width: 400px" />
            <el-button @click="changeDbPath">{{ $t('settings.changePath') }}</el-button>
            <el-button v-if="dbPathIsCustom" @click="restoreDefaultPath">{{ $t('settings.restoreDefault') }}</el-button>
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
            <el-button v-if="exportDirIsCustom" @click="restoreExportDefault" type="danger" plain>{{ $t('settings.restoreDefault') }}</el-button>
          </div>
          <div class="tip">{{ $t('settings.exportDirTip') }}</div>
        </el-form-item>
      </el-form>
    </el-card>

    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.knowledgeNote') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.knowledgeNoteFolder')">
          <div class="db-path-row">
            <el-input
              v-model="settingsStore.noteLocalFolder"
              readonly
              :placeholder="$t('settings.knowledgeNoteFolderPlaceholder')"
              style="max-width: 400px"
            />
            <el-button @click="changeNoteFolder">{{ $t('settings.selectDir') }}</el-button>
            <el-button
              v-if="settingsStore.noteLocalFolder"
              type="danger"
              plain
              @click="clearNoteFolder"
            >{{ $t('settings.clearDir') }}</el-button>
          </div>
          <div class="tip">{{ $t('settings.knowledgeNoteFolderTip') }}</div>
        </el-form-item>
        <el-form-item :label="$t('settings.knowledgeNoteRepoUrl')">
          <el-input
            v-model="settingsStore.noteRepoUrl"
            :placeholder="$t('settings.knowledgeNoteRepoUrlPlaceholder')"
            style="max-width: 400px"
          />
        </el-form-item>
        <el-form-item :label="$t('settings.knowledgeNoteFormat')">
          <el-select v-model="settingsStore.noteDefaultFormat" style="max-width: 200px">
            <el-option v-for="f in noteFormatOptions" :key="f.value" :label="f.label" :value="f.value" />
          </el-select>
          <span class="tip">{{ $t('settings.knowledgeNoteFormatTip') }}（{{ $t('knowledgeNotes.dialog.formatTip') }}）</span>
        </el-form-item>
        <el-form-item :label="$t('settings.knowledgeNoteAutoPush')">
          <el-switch v-model="settingsStore.noteGitAutoPush" />
          <span class="tip">{{ $t('settings.knowledgeNoteAutoPushTip') }}</span>
        </el-form-item>
        <el-form-item :label="$t('settings.knowledgeNoteSubdir')">
          <el-switch v-model="settingsStore.noteSubdirByTopic" />
          <span class="tip">{{ $t('settings.knowledgeNoteSubdirTip') }}</span>
        </el-form-item>
        <el-form-item>
          <el-button type="primary" @click="saveKnowledgeNoteSettings">{{ $t('settings.save') }}</el-button>
        </el-form-item>
      </el-form>
    </el-card>

    <!-- TODO-007: refresh the embedded create-knowledge-doc skill from a local folder -->
    <el-card shadow="never" class="settings-section">
      <template #header>{{ $t('settings.skillSyncTitle') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.skillSource')">
          <div class="db-path-row">
            <el-input
              v-model="skillSource"
              readonly
              data-testid="skill-source-input"
              :placeholder="skillSourceDefault || $t('settings.skillSourcePlaceholder')"
              style="max-width: 400px"
            />
            <el-button @click="changeSkillSource">{{ $t('settings.selectDir') }}</el-button>
            <el-button v-if="skillSource" data-testid="skill-source-reset" @click="resetSkillSource">{{
              $t('settings.restoreDefault')
            }}</el-button>
          </div>
          <div class="tip">{{ $t('settings.skillSourceTip') }}</div>
        </el-form-item>
        <el-form-item>
          <el-button
            type="primary"
            data-testid="skill-sync"
            :loading="syncingSkill"
            @click="syncSkill"
          >{{ $t('settings.syncSkill') }}</el-button>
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
      <template #header>{{ $t('settings.logSettings') }}</template>
      <el-form label-width="120px">
        <el-form-item :label="$t('settings.logLevel')">
          <el-select v-model="logLevel" style="max-width: 200px" @change="changeLogLevel">
            <el-option v-for="lv in logLevels" :key="lv.value" :label="lv.label" :value="lv.value" />
          </el-select>
          <span class="tip">{{ $t('settings.logLevelTip') }}</span>
        </el-form-item>
      </el-form>
    </el-card>

  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useSettingsStore } from '@/stores/settings'
import { useI18n } from 'vue-i18n'
import { setLocale, getLocale } from '@/i18n'

const settingsStore = useSettingsStore()
const { t } = useI18n()

const testing = ref(false)
const dbStats = ref<{ conversations: number; messages: number; tags: number; cards: number } | null>(null)
const dbPath = ref('')
const dbPathIsCustom = ref(false)
const allVendors = ref<{ name: string; displayName: string; enabled: boolean }[]>([])
const shareRunning = ref(false)
const shareUrl = ref('')
const exportDefaultDir = ref('')
const exportDirIsCustom = ref(false)
// TODO-007: create-knowledge-doc skill sync source ("" = use the main-process default).
const skillSource = ref('')
const skillSourceDefault = ref('')
const syncingSkill = ref(false)
const currentLocale = ref(getLocale())
const noteFormatOptions = computed(() => [
  { value: 'auto', label: t('knowledgeNotes.formatOptions.auto') },
  { value: 'brief', label: t('knowledgeNotes.formatOptions.brief') },
  { value: 'single', label: t('knowledgeNotes.formatOptions.single') },
  { value: 'folder', label: t('knowledgeNotes.formatOptions.folder') }
])
const logLevel = ref('INFO')
const logLevels = [
  { value: 'TRACE', label: 'TRACE' },
  { value: 'DEBUG', label: 'DEBUG' },
  { value: 'INFO', label: 'INFO' },
  { value: 'WARN', label: 'WARN' },
  { value: 'ERROR', label: 'ERROR' }
]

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

async function saveCaptureSettings() {
  await settingsStore.saveSettings()
  ElMessage.success(t('settings.captureSaved'))
}

async function loadExportDir() {
  const result = await window.api.export.getDefaultDir()
  if (result.success) {
    exportDefaultDir.value = result.data.path || ''
    exportDirIsCustom.value = !!result.data.isCustom
  }
}

async function changeExportDir() {
  const result = await window.api.export.setDefaultDir()
  if (result.success && result.data.changed) {
    exportDefaultDir.value = result.data.path
    exportDirIsCustom.value = true
    ElMessage.success(t('settings.exportDirSet'))
  }
}

async function restoreExportDefault() {
  await window.api.export.clearDefaultDir()
  await loadExportDir()
  ElMessage.success(t('settings.exportDirCleared'))
}

async function changeNoteFolder() {
  const result = await window.api.notes.pickFolder()
  if (result.success && result.data) {
    settingsStore.noteLocalFolder = result.data
  }
}

function clearNoteFolder() {
  settingsStore.noteLocalFolder = ''
}

async function saveKnowledgeNoteSettings() {
  const result = await settingsStore.saveNoteSettings()
  if (result.success) {
    ElMessage.success(t('settings.knowledgeNoteSaved'))
  } else {
    ElMessage.error(result.error?.message || t('common.failed'))
  }
}

// ─── TODO-007: create-knowledge-doc skill sync ─────────────────────

async function loadSkillSource() {
  const result = await window.api.notes.configGet()
  if (result.success && result.data) {
    skillSourceDefault.value = result.data.skill_source_default || ''
    // Only an explicit override is shown as a value; with none set the input
    // stays empty and its placeholder carries the main-process default, which
    // is also the state 「重置为默认」 returns to.
    skillSource.value = result.data.note_skill_source || ''
  }
}

async function persistSkillSource(value: string) {
  skillSource.value = value
  const result = await window.api.notes.configSet({ note_skill_source: value })
  if (!result.success) {
    ElMessage.error(result.error?.message || t('common.failed'))
  }
}

async function changeSkillSource() {
  const result = await window.api.notes.pickFolder(t('settings.skillSourcePickTitle'))
  if (result.success && result.data) await persistSkillSource(result.data)
}

async function resetSkillSource() {
  // Clear the override instead of freezing today's default path — the
  // main-process default can move (new machine, new checkout), and an empty
  // value means "follow the default" in the input's placeholder too.
  await persistSkillSource('')
}

async function syncSkill() {
  const source = (skillSource.value || skillSourceDefault.value).trim()
  if (!source) {
    ElMessage.error(t('settings.skillSourcePlaceholder'))
    return
  }
  syncingSkill.value = true
  try {
    const result = await window.api.notes.syncSkill(source)
    if (result.success) {
      ElMessage.success(
        t('settings.syncSkillSuccess', {
          copied: result.data.copied.length,
          skipped: result.data.skipped.length
        })
      )
      return
    }
    // The source folder is incomplete — main already listed what is missing
    // and wrote nothing.
    if (result.error?.code === 'SKILL_SOURCE_INCOMPLETE') {
      ElMessage.error(t('settings.syncSkillMissing', { list: result.error.message }))
      return
    }
    ElMessage.error(result.error?.message || t('settings.syncSkillFailed'))
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t('settings.syncSkillFailed'))
  } finally {
    syncingSkill.value = false
  }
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
    dbPathIsCustom.value = !!result.data.isCustom
  }
}

async function changeDbPath() {
  const result = await window.api.db.setPath()
  if (result.success && result.data.changed) {
    dbPath.value = result.data.path
    dbPathIsCustom.value = true
    ElMessage.success(t('settings.changePathTip'))
  }
}

async function restoreDefaultPath() {
  const result = await window.api.db.restoreDefaultPath()
  if (result.success) {
    dbPath.value = result.data.path
    dbPathIsCustom.value = false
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

async function loadLogLevel() {
  const result = await window.api.settings.get('log_level')
  if (result.success && result.data) {
    logLevel.value = result.data
  }
}

async function changeLogLevel(level: string) {
  await window.api.settings.set('log_level', level)
  logLevel.value = level
  ElMessage.success(t('settings.logLevelSaved'))
}

onMounted(async () => {
  await settingsStore.loadSettings()
  loadDbStats()
  loadDbPath()
  loadVendors()
  loadShareStatus()
  loadExportDir()
  loadLogLevel()
  loadSkillSource()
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
