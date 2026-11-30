<template>
  <div class="vendor-chat">
    <!-- TODO-036: a failed platform page is never shown as a loaded chat. The
         only recovery path is this explicit retry (also available from the top
         platform tab), which triggers exactly one main-process reload. -->
    <div v-if="loadState === 'failed'" class="vendor-placeholder">
      <el-empty :description="failureDescription">
        <template #image>
          <span style="font-size: 64px">⚠️</span>
        </template>
        <el-button
          type="primary"
          :loading="retrying"
          @click="retryLoad"
        >{{ $t('vendorChat.retryLoad') }}</el-button>
      </el-empty>
    </div>

    <div v-else-if="loadState === 'loading'" class="vendor-placeholder">
      <el-empty :description="$t('vendorChat.loading', { name: vendorName })">
        <template #image>
          <span style="font-size: 64px">🫛</span>
        </template>
      </el-empty>
    </div>

    <div v-else class="vendor-placeholder">
      <el-empty :description="$t('vendorChat.loaded', { name: vendorName })">
        <template #image>
          <span style="font-size: 64px">🫛</span>
        </template>
        <el-button
          type="primary"
          @click="showVendorView"
        >{{ $t('vendorChat.show', { name: vendorName }) }}</el-button>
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
import { ref, computed, watch, onMounted, onUnmounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { Download } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'

interface ViewStateSnapshot {
  vendor: string
  state: 'loading' | 'ready' | 'failed'
  url: string
  errorCode?: number
  errorDescription?: string
}

const props = defineProps<{
  vendorName: string
}>()

const { t } = useI18n()
const capturing = ref(false)
const retrying = ref(false)
const loadState = ref<'loading' | 'ready' | 'failed'>('loading')
const lastError = ref<{ code?: number; description?: string }>({})

const failureDescription = computed(() => {
  const { code, description } = lastError.value
  const detail = code === undefined ? '' : ` (${code}${description ? ` ${description}` : ''})`
  return t('vendorChat.loadFailed', { name: props.vendorName, detail })
})

function applyViewState(snapshot: ViewStateSnapshot): void {
  if (!snapshot || snapshot.vendor !== props.vendorName) return
  loadState.value = snapshot.state
  lastError.value = snapshot.state === 'failed'
    ? { code: snapshot.errorCode, description: snapshot.errorDescription }
    : {}
}

/** Prefer the structured failed snapshot (Chromium code) over the prose envelope. */
async function applyFailedStateFallback(): Promise<void> {
  try {
    const snapshot = await window.api.vendor.viewState(props.vendorName)
    if (snapshot?.state === 'failed') applyViewState(snapshot)
  } catch {
    // Keep the generic failure copy when the state request cannot be served.
  }
}

async function retryLoad() {
  retrying.value = true
  try {
    const result = await window.api.vendor.switch(props.vendorName)
    if (result && result.success === false) {
      loadState.value = 'failed'
      await applyFailedStateFallback()
    }
  } catch (err: any) {
    ElMessage.error(t('vendorChat.captureError', { msg: err.message }))
  } finally {
    retrying.value = false
  }
}

async function showVendorView() {
  // The button is only offered for a ready-but-detached view. Keep that
  // invariant even if the state changed between the render and the click.
  if (loadState.value === 'failed') return
  const result = await window.api.vendor.showView(props.vendorName, true)
  if (result && result.success === false) {
    loadState.value = 'failed'
    await applyFailedStateFallback()
  }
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

let unsubscribeViewState: (() => void) | undefined

async function refreshViewState(): Promise<void> {
  try {
    applyViewState(await window.api.vendor.viewState(props.vendorName))
  } catch {
    // No state yet — the page load will push one via the change event.
  }
}

watch(() => props.vendorName, refreshViewState)

onMounted(async () => {
  // View management is handled by App.vue via vendor:switch; here we only
  // mirror the main-process load state into the placeholder.
  unsubscribeViewState = window.api.vendor.onViewStateChanged(applyViewState)
  await refreshViewState()
})

onUnmounted(() => {
  unsubscribeViewState?.()
  // Don't hide here — App.vue controls view lifecycle via vendor:switch/showView.
})

// When vendorName prop changes (route param change), App.vue already called
// vendor:switch. Re-read the state for the new platform.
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
