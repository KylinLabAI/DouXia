<template>
  <Teleport to="body">
    <div v-if="visible" class="slider-overlay">
      <div
        class="slider-card"
        role="dialog"
        aria-modal="true"
        aria-labelledby="slider-challenge-title"
      >
        <div class="slider-head">
          <span id="slider-challenge-title" class="slider-title">{{ rejected ? '验证未通过，请重试' : '安全验证' }}</span>
          <button
            type="button"
            class="slider-close"
            aria-label="关闭安全验证"
            @click="cancel"
          >
            <el-icon :size="18"><Close /></el-icon>
          </button>
        </div>

        <p v-if="rejected" class="slider-reject">{{ rejectionText }}</p>
        <p v-else class="slider-hint">拖动滑块完成拼图，验证你是真人操作。</p>

        <div
          v-if="challenge"
          ref="puzzleEl"
          class="slider-puzzle"
          :style="{ width: displayWidth + 'px', height: displayHeight + 'px' }"
        >
          <img class="slider-bg" :src="bgUrl" alt="拼图验证背景" draggable="false" />
          <img
            class="slider-piece"
            :src="pieceUrl"
            alt="待拖入缺口的拼图块"
            draggable="false"
            :style="{ top: pieceTop + 'px', left: userX + 'px', transform: `scale(${scale})` }"
          />
        </div>

        <div class="slider-bar" :style="{ width: displayWidth + 'px' }">
          <div class="slider-fill" :style="{ width: userX + 'px' }"></div>
          <div
            class="slider-handle"
            :style="{ left: userX + 'px' }"
            @pointerdown="startDrag"
          >
            <el-icon :size="14"><Right /></el-icon>
          </div>
          <span v-if="userX <= 0" class="slider-bar-hint">向右拖动滑块</span>
        </div>
      </div>
    </div>
  </Teleport>
</template>

<script setup lang="ts">
/**
 * SliderChallenge.vue — the renderer half of the slider verification flow
 * (Phase E). The flow lives in the MAIN process: an SDK call escalates there,
 * the challenge is pushed here (`lianxia:slider-challenge`), the user drags
 * the piece, and the trajectory is submitted back via `lianxia:slider-solve`.
 * A `lianxia:slider-pending` probe on mount recovers a challenge that was
 * raised before this window could receive events.
 *
 * The component never talks to the SDK — only the main-process bridge.
 */
import { computed, onBeforeUnmount, onMounted, ref } from 'vue'
import { Close, Right } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { buildSliderSolution, trackPoint, type SliderTrackPoint } from './slider-track'

interface SliderChallenge {
  token: string
  bg_base64: string
  slider_base64: string
  target_y: number
  image_width: number
}

const DISPLAY_WIDTH = 300
/** Rendered puzzle height — challenges ship a square-ish background. */
const DISPLAY_HEIGHT = 180

const visible = ref(false)
const challenge = ref<SliderChallenge | null>(null)
const rejected = ref(false)
const rejectionKind = ref<string>('')
const userX = ref(0)
const puzzleEl = ref<HTMLElement | null>(null)

const dragging = ref(false)
let startedAt = 0
let originX = 0
let originY = 0
let track: SliderTrackPoint[] = []

const bgUrl = computed(() => (challenge.value ? `data:image/png;base64,${challenge.value.bg_base64}` : ''))
const pieceUrl = computed(() => (challenge.value ? `data:image/png;base64,${challenge.value.slider_base64}` : ''))
/** Scale factor from the challenge's authoring frame to the display frame. */
const scale = computed(() => (challenge.value ? DISPLAY_WIDTH / challenge.value.image_width : 1))
const displayWidth = DISPLAY_WIDTH
const displayHeight = DISPLAY_HEIGHT
const pieceTop = computed(() => (challenge.value ? Math.round(challenge.value.target_y * scale.value) : 0))

const rejectionText = computed(() => {
  switch (rejectionKind.value) {
    case 'position':
      return '滑块落点与目标位置不符，请对准缺口后再松手。'
    case 'trajectory':
      return '拖动轨迹未通过检测，请以自然的速度拖动。'
    default:
      return '验证未通过，请重试。'
  }
})

function onPointerMove(e: PointerEvent): void {
  if (!dragging.value) return
  const rect = puzzleEl.value?.getBoundingClientRect()
  if (!rect) return
  const next = Math.min(Math.max(e.clientX - rect.left, 0), displayWidth)
  track.push(trackPoint(e.clientX, e.clientY, rect.left, originY, startedAt))
  userX.value = next
}

async function onPointerUp(): Promise<void> {
  if (!dragging.value) return
  dragging.value = false
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
  const ch = challenge.value
  if (!ch) return
  if (userX.value <= 0) {
    userX.value = 0
    return
  }
  const solution = buildSliderSolution({
    token: ch.token,
    userX: userX.value,
    originalWidth: ch.image_width,
    displayWidth: displayWidth,
    track,
  })
  try {
    const res = await window.api.lianxia.sliderSolve(solution)
    if (!res?.success) {
      ElMessage.error(res?.error?.message || '验证提交失败，请重试')
      return
    }
    if (res.data?.accepted === false) {
      // The payload did not answer the displayed challenge (stale window) —
      // keep the dialog open; the main process still waits for an answer.
      rejected.value = true
      rejectionKind.value = 'other'
      return
    }
    // Accepted by the bridge: close optimistically. The main process retries
    // the original call with this solution; if the SERVER then rejects the
    // trajectory, a fresh challenge arrives via `lianxia:slider-challenge`
    // (rejected=true) and reopens the dialog with the reason.
    visible.value = false
    challenge.value = null
  } catch {
    ElMessage.error('验证提交失败，请重试')
  }
}

function startDrag(e: PointerEvent): void {
  if (!challenge.value) return
  dragging.value = true
  startedAt = performance.now()
  originY = e.clientY
  const rect = puzzleEl.value?.getBoundingClientRect()
  originX = rect?.left ?? 0
  track = []
  track.push(trackPoint(e.clientX, e.clientY, originX, originY, startedAt))
  ;(e.target as HTMLElement).setPointerCapture?.(e.pointerId)
  window.addEventListener('pointermove', onPointerMove)
  window.addEventListener('pointerup', onPointerUp)
}

function applyChallenge(payload: { challenge: SliderChallenge; rejected: boolean; rejection?: { kind?: string } }): void {
  challenge.value = payload.challenge
  rejected.value = payload.rejected
  rejectionKind.value = payload.rejection?.kind ?? ''
  userX.value = 0
  track = []
  visible.value = true
}

async function probePending(): Promise<void> {
  try {
    const res = await window.api.lianxia.sliderPending()
    if (res?.success && res.data?.pending) {
      applyChallenge({
        challenge: res.data.challenge,
        rejected: !!res.data.rejected,
        rejection: res.data.rejection,
      })
    }
  } catch {
    /* the probe is best-effort */
  }
}

async function cancel(): Promise<void> {
  visible.value = false
  challenge.value = null
  try {
    await window.api.lianxia.sliderCancel()
  } catch {
    /* best-effort */
  }
}

onMounted(() => {
  window.api.lianxia.onSliderChallenge((payload) => {
    applyChallenge({
      challenge: payload.challenge as SliderChallenge,
      rejected: !!payload.rejected,
      rejection: payload.rejection as { kind?: string } | undefined,
    })
  })
  // Main-initiated dismissal (e.g. a concurrent escalation superseded the
  // displayed challenge): clear the overlay even though the renderer did not
  // start the close.
  window.api.lianxia.onSliderDismiss(() => {
    visible.value = false
    challenge.value = null
    rejected.value = false
    rejectionKind.value = ''
    userX.value = 0
    track = []
  })
  void probePending()
})

onBeforeUnmount(() => {
  window.removeEventListener('pointermove', onPointerMove)
  window.removeEventListener('pointerup', onPointerUp)
})
</script>

<style scoped>
.slider-overlay {
  position: fixed;
  inset: 0;
  z-index: 3000;
  display: flex;
  align-items: center;
  justify-content: center;
  background: rgba(0, 0, 0, 0.45);
}

.slider-card {
  width: 360px;
  padding: 16px;
  border-radius: 8px;
  background: #fff;
  box-shadow: 0 8px 30px rgba(0, 0, 0, 0.18);
}

.slider-head {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 8px;
}

.slider-title {
  font-size: 15px;
  font-weight: 600;
}

.slider-close {
  display: flex;
  align-items: center;
  justify-content: center;
  padding: 2px;
  border: none;
  background: transparent;
  cursor: pointer;
  color: #909399;
}

.slider-close:focus-visible {
  outline: 2px solid #409eff;
  outline-offset: 2px;
  border-radius: 4px;
}

.slider-hint,
.slider-reject {
  margin: 0 0 10px;
  font-size: 13px;
  color: #606266;
}

.slider-reject {
  color: #e6a23c;
}

.slider-puzzle {
  position: relative;
  margin: 0 auto 12px;
  border-radius: 4px;
  overflow: hidden;
  background: #f5f7fa;
}

.slider-bg,
.slider-piece {
  position: absolute;
  inset: 0;
  width: 100%;
  height: 100%;
  user-select: none;
  -webkit-user-drag: none;
}

.slider-piece {
  position: absolute;
  width: auto;
  height: auto;
  max-width: none;
  max-height: none;
  transform-origin: 0 0;
  user-select: none;
  -webkit-user-drag: none;
}

.slider-bar {
  position: relative;
  margin: 0 auto;
  height: 36px;
  border-radius: 18px;
  background: #f0f2f5;
  overflow: hidden;
}

.slider-fill {
  position: absolute;
  top: 0;
  left: 0;
  height: 100%;
  background: #d9ecff;
}

.slider-handle {
  position: absolute;
  top: 3px;
  width: 30px;
  height: 30px;
  border-radius: 50%;
  background: #409eff;
  color: #fff;
  display: flex;
  align-items: center;
  justify-content: center;
  cursor: grab;
  touch-action: none;
}

.slider-handle:active {
  cursor: grabbing;
}

.slider-bar-hint {
  position: absolute;
  left: 0;
  right: 0;
  top: 0;
  bottom: 0;
  display: flex;
  align-items: center;
  justify-content: center;
  font-size: 12px;
  color: #909399;
  pointer-events: none;
}
</style>
