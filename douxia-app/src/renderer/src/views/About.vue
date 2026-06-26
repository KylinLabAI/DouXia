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
        <el-descriptions-item label="Copyright">© KylinLab.tech</el-descriptions-item>
      </el-descriptions>
    </el-card>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import appIcon from '@/assets/icon.png'

const appVersion = ref('')

onMounted(async () => {
  try {
    const result = await window.api.app.getVersion()
    if (result.success) {
      appVersion.value = result.data
    }
  } catch {
    appVersion.value = ''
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
