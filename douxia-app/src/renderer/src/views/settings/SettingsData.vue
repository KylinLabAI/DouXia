<template>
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
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'

const { t } = useI18n()

const dbStats = ref<{ conversations: number; messages: number; tags: number; cards: number } | null>(null)
const dbPath = ref('')
const dbPathIsCustom = ref(false)
const exportDefaultDir = ref('')
const exportDirIsCustom = ref(false)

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

onMounted(() => {
  loadDbStats()
  loadDbPath()
  loadExportDir()
})
</script>

<style scoped>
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
