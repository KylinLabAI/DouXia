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
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import appIcon from '@/assets/icon.png'

const appVersion = ref('')
const appCommit = ref('')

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
</style>
