<template>
  <div class="about-page">
    <div class="about-hero">
      <img :src="appIcon" class="about-logo" alt="DouXia" />
      <h2 class="about-name">{{ $t('app.name') }}</h2>
      <p class="about-version">v{{ appVersion }}</p>
    </div>

    <el-card shadow="never" class="about-section">
      <template #header>{{ $t('settings.about') }}</template>
      <el-descriptions :column="1" border size="small">
        <el-descriptions-item :label="$t('settings.appName')">{{ $t('app.name') }}</el-descriptions-item>
        <el-descriptions-item :label="$t('settings.version')">{{ appVersion }}</el-descriptions-item>
        <el-descriptions-item v-if="shortCommit" :label="$t('settings.commit')">{{ shortCommit }}</el-descriptions-item>
        <el-descriptions-item label="Copyright">© KylinLab.tech</el-descriptions-item>
      </el-descriptions>
    </el-card>

    <el-card shadow="never" class="about-section">
      <template #header>{{ $t('settings.updateCheck') }}</template>
      <div class="about-update">
        <p class="about-update-status">{{ updateStatusText }}</p>
        <div class="about-update-actions">
          <el-button
            size="small"
            :loading="updateChecking || updateDownloading"
            @click="updatePrimaryAction"
          >
            {{ updateButtonLabel }}
          </el-button>
        </div>
      </div>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import appIcon from '@/assets/icon.png'
import { compareVersionStrings } from '../../../shared/semver'

const { t } = useI18n()

const appVersion = ref('')
const appCommit = ref('')

// ─── Update lifecycle (Phase D D1 + Phase E) ──────────────────────
// The main process owns the flow state (lastUpdate / pendingUpdatePath);
// this card mirrors it: check → download (progress) → install+restart.
const updateChecking = ref(false)
const updateDownloading = ref(false)
const updateProgress = ref(0)
const updateReady = ref(false)
const updateVersion = ref<string | null>(null)
const updateError = ref('')

const updateStatusText = computed(() => {
  if (updateError.value) return t('settings.updateFailed', { message: updateError.value })
  if (updateReady.value) return t('settings.updateDownloaded')
  if (updateDownloading.value) return t('settings.updateDownloading', { percent: updateProgress.value })
  if (updateVersion.value) return t('settings.updateAvailable', { version: updateVersion.value })
  return updateChecking.value ? t('settings.updateChecking') : ''
})

const updateButtonLabel = computed(() => {
  if (updateReady.value) return t('settings.updateInstall')
  if (updateDownloading.value) return t('settings.updateDownloading', { percent: updateProgress.value })
  if (updateChecking.value) return t('settings.updateChecking')
  return updateVersion.value ? t('settings.updateDownload') : t('settings.updateCheckBtn')
})

function updatePrimaryAction(): void {
  if (updateReady.value) {
    void installUpdate()
  } else if (updateVersion.value) {
    void downloadUpdate()
  } else {
    void checkForUpdates()
  }
}

async function checkForUpdates(): Promise<void> {
  updateChecking.value = true
  updateError.value = ''
  try {
    const res = await window.api.lianxia.updateCheck()
    if (!res.success) {
      updateError.value = res.error?.message ?? ''
      return
    }
    if (!res.data.ok) {
      updateError.value = res.data.error ?? ''
      return
    }
    if (res.data.result?.action === 'optional' && res.data.result.version) {
      // Downgrade guard (second layer; the main process already filters in
      // checkForUpdate): a stale mirror must never be advertised as 新版本.
      const offered = res.data.result.version
      if (appVersion.value && compareVersionStrings(offered, appVersion.value) <= 0) {
        updateVersion.value = null
        ElMessage.success(t('settings.updateUpToDate'))
        return
      }
      updateVersion.value = offered
    } else {
      updateVersion.value = null
      ElMessage.success(t('settings.updateUpToDate'))
    }
  } finally {
    updateChecking.value = false
  }
}

async function downloadUpdate(): Promise<void> {
  updateDownloading.value = true
  updateProgress.value = 0
  updateError.value = ''
  try {
    const res = await window.api.lianxia.updateDownload()
    if (!res.success) {
      updateError.value = res.error?.message ?? ''
      return
    }
    if (res.data.ok) updateReady.value = true
  } finally {
    updateDownloading.value = false
  }
}

async function installUpdate(): Promise<void> {
  updateError.value = ''
  try {
    const res = await window.api.lianxia.updateInstall()
    if (!res.success) updateError.value = res.error?.message ?? ''
    // On success the main process quits / relaunches as part of the install.
  } catch {
    updateError.value = ''
  }
}

// First 7 chars of the build-time git SHA; hidden for builds without git
// metadata ('unknown') so the row never shows a meaningless value (TODO-018).
const shortCommit = computed(() => {
  const commit = appCommit.value
  return commit && commit !== 'unknown' ? commit.slice(0, 7) : ''
})

onMounted(async () => {
  try {
    const result = await window.api.app.getVersion()
    if (result.success) {
      appVersion.value = result.data.version
      appCommit.value = result.data.commit ?? ''
    }
  } catch {
    appVersion.value = ''
    appCommit.value = ''
  }
})
</script>

<style scoped>
.about-page {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 24px;
  max-width: 560px;
  margin: 0 auto;
  padding-top: 40px;
}

.about-hero {
  display: flex;
  flex-direction: column;
  align-items: center;
  gap: 12px;
}

.about-logo {
  width: 128px;
  height: 128px;
  object-fit: contain;
  border-radius: 24px;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.08);
}

.about-name {
  font-size: 24px;
  font-weight: 700;
  color: #303133;
  margin: 0;
}

.about-version {
  font-size: 14px;
  color: #909399;
  margin: 0;
}

.about-section {
  width: 100%;
  margin-top: 0;
}

.about-update {
  display: flex;
  flex-direction: column;
  gap: 10px;
}

.about-update-status {
  margin: 0;
  font-size: 13px;
  color: #606266;
  min-height: 18px;
}

.about-update-actions {
  display: flex;
  justify-content: flex-end;
}
</style>
