<template>
  <div class="doubao-chat">
    <div class="doubao-placeholder">
      <el-empty :description="$t('vendorChat.loaded', { name: 'Doubao' })">
        <template #image>
          <span style="font-size: 64px">🫛</span>
        </template>
        <el-button type="primary" @click="showDoubao">{{ $t('vendorChat.show', { name: 'Doubao' }) }}</el-button>
      </el-empty>
    </div>
    <el-button
      class="capture-fab"
      type="primary"
      circle
      size="large"
      title="采集当前对话"
      @click="captureManual"
      :loading="capturing"
    >
      <el-icon v-if="!capturing"><Download /></el-icon>
    </el-button>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { Download } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

const { t } = useI18n()
const capturing = ref(false)

function showDoubao() {
  window.api.doubao.showView(true)
}

async function captureManual() {
  capturing.value = true
  try {
    const result = await window.api.capture.manual()
    if (result.success) {
      ElMessage.success(t('vendorChat.captureSuccess', { count: result.data.message_count }))
    } else {
      ElMessage.warning(result.error?.message || t('vendorChat.captureFailed'))
    }
  } catch (err: any) {
    ElMessage.error(t('vendorChat.captureError', { msg: err.message }))
  } finally {
    capturing.value = false
  }
}

onMounted(() => {
  window.api.doubao.showView(true)
})

onUnmounted(() => {
  window.api.doubao.showView(false)
})
</script>

<style scoped>
.doubao-chat {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
}

.doubao-placeholder {
  text-align: center;
}

.capture-fab {
  position: fixed;
  bottom: 48px;
  right: 24px;
  z-index: 100;
  width: 48px;
  height: 48px;
  opacity: 0.7;
  transition: opacity 0.2s;
}

.capture-fab:hover {
  opacity: 1;
}
</style>
