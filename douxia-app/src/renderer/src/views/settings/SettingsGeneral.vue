<template>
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
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '@/stores/settings'
import { setLocale, getLocale } from '@/i18n'

const settingsStore = useSettingsStore()
const { t } = useI18n()

const shareRunning = ref(false)
const shareUrl = ref('')
const currentLocale = ref(getLocale())
const logLevel = ref('INFO')
const logLevels = [
  { value: 'TRACE', label: 'TRACE' },
  { value: 'DEBUG', label: 'DEBUG' },
  { value: 'INFO', label: 'INFO' },
  { value: 'WARN', label: 'WARN' },
  { value: 'ERROR', label: 'ERROR' }
]

async function saveCaptureSettings() {
  // TODO-043: the AI configuration is profile-based now (SettingsAi.vue); the
  // general tab only persists its own capture toggle.
  await window.api.settings.set('auto_capture', settingsStore.autoCapture.toString())
  ElMessage.success(t('settings.captureSaved'))
}

function changeLanguage(locale: string) {
  setLocale(locale)
  currentLocale.value = locale
  ElMessage.success(t('settings.languageSettings'))
  // Reload to apply Element Plus locale change
  setTimeout(() => window.location.reload(), 500)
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

onMounted(() => {
  loadShareStatus()
  loadLogLevel()
})
</script>

<style scoped>
.tip {
  margin-left: 12px;
  font-size: 12px;
  color: #909399;
}
</style>
