<template>
  <Teleport to="body">
    <transition name="notice-slide">
      <!-- Forced update: a true modal (§6.5) — role=dialog + aria-modal, no
           "稍后" escape hatch. Regular update: a polite status banner. -->
      <div
        v-if="visible"
        class="update-notice"
        :class="{ ready: isReady, modal: force }"
        :role="force ? 'dialog' : 'status'"
        :aria-modal="force ? 'true' : undefined"
        aria-labelledby="update-notice-title"
      >
        <div class="update-notice-main">
          <template v-if="!isReady">
            <span id="update-notice-title" class="update-notice-text">
              {{ version ? `豆下 ${version} 可用` : '发现新版本' }}
              <span v-if="force" class="update-notice-force">（必须更新）</span>
            </span>
            <span v-if="releaseNotes" class="update-notice-notes-toggle">
              <el-button link size="small" @click="showNotes = !showNotes">
                {{ showNotes ? '收起更新日志' : '查看更新日志' }}
              </el-button>
            </span>
            <pre v-if="showNotes && releaseNotes" class="update-notice-notes">{{ releaseNotes }}</pre>
            <span v-if="downloading" class="update-notice-progress" role="progressbar" aria-valuemin="0" aria-valuemax="100" :aria-valuenow="progress">
              {{ `下载中 ${progress}%` }}
            </span>
            <span class="update-notice-actions">
              <!-- Forced updates render NO dismiss button at all (not merely
                   disabled) — the modal must have no escape hatch. -->
              <el-button v-if="!force" size="small" @click="dismiss">稍后</el-button>
              <el-button size="small" type="primary" :loading="downloading" @click="download">
                {{ downloading ? `下载中 ${progress}%` : '下载更新' }}
              </el-button>
            </span>
          </template>
          <template v-else>
            <span id="update-notice-title" class="update-notice-text">更新包已就绪，安装后即可完成升级。</span>
            <span class="update-notice-actions">
              <el-button size="small" type="primary" @click="install">安装并重启</el-button>
            </span>
          </template>
        </div>
      </div>
    </transition>
  </Teleport>
</template>

<script setup lang="ts">
/**
 * UpdateNotice.vue — the renderer half of the in-app update lifecycle
 * (Phase D D1 + Phase E). The MAIN process owns the whole flow state: the
 * startup loop pushes `lianxia:update-available`, the download streams with
 * `lianxia:update-progress`, and the verified package lands with
 * `lianxia:update-ready`. This component only mirrors that state and asks the
 * main process to download / install — the renderer never passes a path.
 *
 * Forced updates (`isForceUpgrade`) render as a true modal (role=dialog +
 * aria-modal) with no dismiss button and carry the release notes; regular
 * updates are polite status banners that can be dismissed.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { ElMessage } from 'element-plus'
import { compareVersionStrings } from '../../../shared/semver'

interface UpdatePayload {
  version?: string
  isForceUpgrade?: boolean
  releaseNotes?: string
}

const visible = ref(false)
const version = ref<string | undefined>(undefined)
const force = ref(false)
const releaseNotes = ref<string | undefined>(undefined)
const showNotes = ref(false)
const downloading = ref(false)
const progress = ref(0)
const isReady = ref(false)

let offAvailable: (() => void) | null = null
let offProgress: (() => void) | null = null
let offReady: (() => void) | null = null

const canInstall = computed(() => isReady.value)

function dismiss(): void {
  if (force.value) return
  visible.value = false
}

async function download(): Promise<void> {
  downloading.value = true
  progress.value = 0
  try {
    const res = await window.api.lianxia.updateDownload()
    downloading.value = false
    if (!res?.success) {
      ElMessage.error(res?.error?.message || '更新下载失败')
      return
    }
    // `lianxia:update-ready` flips the notice to the install state; the
    // invoke result is a fallback for a missed push.
    if (res.data?.ok) isReady.value = true
  } catch {
    downloading.value = false
    ElMessage.error('更新下载失败')
  }
}

async function install(): Promise<void> {
  if (!canInstall.value) return
  try {
    const res = await window.api.lianxia.updateInstall()
    if (!res?.success) {
      ElMessage.error(res?.error?.message || '安装失败，请稍后重试')
      return
    }
    // The main process quits / relaunches as part of the platform install.
  } catch {
    ElMessage.error('安装失败，请稍后重试')
  }
}

onMounted(() => {
  offAvailable = window.api.lianxia.onUpdateAvailable((update) => {
    const u = update as UpdatePayload
    // Defensive downgrade guard (second layer; the main process already
    // filters in checkForUpdate): a pushed version that is not strictly
    // newer than the running one must not render a banner. A SERVER-FORCED
    // upgrade bypasses the guard — the server explicitly mandates it, even
    // at an equal/lower version. Version probe failure is fail-open: a
    // lost probe never suppresses an update notice.
    if (u?.version && !u.isForceUpgrade) {
      window.api.app
        .getVersion()
        .then((res) => {
          const running = res?.data?.version
          if (running && compareVersionStrings(u.version as string, running) <= 0) return
          applyUpdate(u)
        })
        .catch(() => applyUpdate(u))
      return
    }
    applyUpdate(u)
  })
  offProgress = window.api.lianxia.onUpdateProgress((p) => {
    const pct = (p as { percent?: number })?.percent
    if (typeof pct === 'number') progress.value = Math.round(pct)
  })
  offReady = window.api.lianxia.onUpdateReady(() => {
    downloading.value = false
    isReady.value = true
    visible.value = true
  })
})

onBeforeUnmount(() => {
  offAvailable?.()
  offProgress?.()
  offReady?.()
})

function applyUpdate(u: UpdatePayload): void {
  version.value = u?.version
  force.value = !!u?.isForceUpgrade
  releaseNotes.value = u?.releaseNotes
  showNotes.value = false
  isReady.value = false
  visible.value = true
}
</script>

<style scoped>
.update-notice {
  position: fixed;
  top: 56px;
  right: 16px;
  z-index: 2500;
  min-width: 280px;
  max-width: 360px;
  padding: 10px 14px;
  border-radius: 8px;
  background: #ecf5ff;
  border: 1px solid #d9ecff;
  box-shadow: 0 4px 16px rgba(0, 0, 0, 0.1);
}

.update-notice.ready {
  background: #f0f9eb;
  border-color: #e1f3d8;
}

/* Forced-update modal: centered, blocking, above everything else. */
.update-notice.modal {
  top: 0;
  right: 0;
  left: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  min-width: 0;
  max-width: none;
  background: rgba(0, 0, 0, 0.35);
  border-radius: 0;
}

.update-notice.modal .update-notice-main {
  background: #ecf5ff;
  border: 1px solid #d9ecff;
  border-radius: 8px;
  box-shadow: 0 8px 32px rgba(0, 0, 0, 0.25);
  padding: 16px 20px;
  min-width: 320px;
  max-width: 480px;
}

.update-notice-main {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.update-notice-text {
  font-size: 13px;
  color: #303133;
}

.update-notice-force {
  color: #f56c6c;
}

.update-notice-notes-toggle {
  display: flex;
  justify-content: flex-start;
}

.update-notice-notes {
  margin: 0;
  padding: 8px 10px;
  max-height: 160px;
  overflow: auto;
  font-size: 12px;
  font-family: inherit;
  white-space: pre-wrap;
  background: #fff;
  border: 1px solid #e4e7ed;
  border-radius: 4px;
  color: #606266;
}

.update-notice-progress {
  font-size: 12px;
  color: #409eff;
}

.update-notice-actions {
  display: flex;
  justify-content: flex-end;
  gap: 8px;
}

.notice-slide-enter-active,
.notice-slide-leave-active {
  transition: transform 0.25s ease, opacity 0.25s ease;
}

.notice-slide-enter-from,
.notice-slide-leave-to {
  transform: translateY(-8px);
  opacity: 0;
}
</style>
