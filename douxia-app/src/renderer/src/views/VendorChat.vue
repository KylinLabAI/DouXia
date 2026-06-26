<template>
  <div class="vendor-chat">
    <div class="vendor-placeholder">
      <el-empty :description="$t('vendorChat.loaded', { name: vendorName })">
        <template #image>
          <span style="font-size: 64px">🫛</span>
        </template>
        <el-button type="primary" @click="showVendorView">{{ $t('vendorChat.show', { name: vendorName }) }}</el-button>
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
import { ref, onMounted, onUnmounted, watch } from 'vue'
import { useI18n } from 'vue-i18n'
import { Download } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

const props = defineProps<{
  vendorName: string
}>()

const { t } = useI18n()
const capturing = ref(false)

function showVendorView() {
  window.api.vendor.showView(props.vendorName, true)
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
  // View management is handled by App.vue via vendor:switch.
  // Do NOT call showView here — it overrides the correct vendor switch
  // and causes the wrong BrowserView to show on startup.
})

onUnmounted(() => {
  // Don't hide here — App.vue controls view lifecycle via vendor:switch/showView.
})

// When vendorName prop changes (route param change), App.vue already called vendor:switch.
// No extra showView calls needed.

</script>

<style scoped>
.vendor-chat {
  height: 100%;
  display: flex;
  align-items: center;
  justify-content: center;
  position: relative;
}

.vendor-placeholder {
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
