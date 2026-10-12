<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '@/stores/settings'
import { useNotesStore, type NoteProgressEvent } from '@/stores/notes'

const props = defineProps<{
  modelValue: boolean
  conversationIds: string[]
  /** §12.2 体量提示: total messages behind the selected conversations. */
  sourceMessageCount?: number
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
  (e: 'generated'): void
}>()

const { t } = useI18n()
const settings = useSettingsStore()
const notes = useNotesStore()

const generating = ref(false)
const previewing = ref(false)
const format = ref<string>('auto')
const autoPush = ref(false)
const noteFolder = ref<string>('')

const previewVisible = ref(false)
const previewFormat = ref('')
const previewFiles = ref<{ rel_path: string; content: string }[]>([])
const previewActive = ref('')

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

watch(
  () => props.modelValue,
  async (open) => {
    // Close (or reset on next open) the preview panel together with the dialog.
    if (!open) {
      resetPreview()
      return
    }
    await settings.loadNoteSettings()
    noteFolder.value = settings.noteLocalFolder
    format.value = ['auto', 'brief', 'single', 'folder'].includes(settings.noteDefaultFormat)
      ? settings.noteDefaultFormat
      : 'auto'
    autoPush.value = settings.noteGitAutoPush
    resetPreview()
  }
)

const errorText = ref('')

function resetPreview() {
  previewVisible.value = false
  previewFormat.value = ''
  previewFiles.value = []
  previewActive.value = ''
}

function showError(code?: string, message?: string): string {
  const known: Record<string, string> = {
    NOTE_FOLDER_NOT_SET: t('knowledgeNotes.dialog.folderRequired'),
    AI_NOT_CONFIGURED: t('knowledgeNotes.dialog.aiNotConfigured'),
    CONVERSATION_NOT_FOUND: t('knowledgeNotes.dialog.conversationNotFound'),
    FORMAT_UNSUPPORTED: t('knowledgeNotes.dialog.formatUnsupported'),
    WRITE_FAILED: t('knowledgeNotes.dialog.writeFailed'),
    AI_ERROR: t('knowledgeNotes.dialog.aiFailed')
  }
  errorText.value = (code && known[code]) || message || t('knowledgeNotes.dialog.aiFailed')
  ElMessage.error(errorText.value)
  return errorText.value
}

// §12.4 progress mask — this run's slice of the store's shared progress stream.
const PHASES: NoteProgressEvent['phase'][] = ['merge', 'ai', 'write', 'git']
const myProgress = computed<NoteProgressEvent | null>(() => {
  const ev = notes.progress
  if (!ev) return null
  return ev.ids.some((id) => props.conversationIds.includes(id)) ? ev : null
})
const phaseIndex = (p: NoteProgressEvent['phase']) => PHASES.indexOf(p)
const currentPhaseIndex = computed(() => (myProgress.value ? phaseIndex(myProgress.value.phase) : -1))
const progressPercent = computed(() => {
  const ev = myProgress.value
  if (!ev || ev.total <= 0) return 0
  return Math.min(100, Math.round((ev.done / ev.total) * 100))
})
const progressLabel = computed(() => {
  const ev = myProgress.value
  if (!ev) return ''
  return ev.label || t(`knowledgeNotes.progress.${ev.phase}`)
})

async function handlePreview() {
  if (!props.conversationIds.length) return
  previewing.value = true
  errorText.value = ''
  try {
    const result = await window.api.notes.preview({
      conversationIds: [...props.conversationIds],
      format: format.value
    })
    if (!result.success || !result.data?.json) {
      showError(result.error?.code, result.error?.message)
      return
    }
    previewFormat.value = result.data.format
    previewFiles.value = result.data.json.files
    previewActive.value = previewFiles.value[0]?.rel_path ?? ''
    previewVisible.value = true
  } catch (err: any) {
    showError(undefined, err?.message)
  } finally {
    previewing.value = false
  }
}

async function handleGenerate() {
  if (!noteFolder.value) {
    ElMessage.error(t('knowledgeNotes.dialog.folderRequired'))
    return
  }
  const runIds = [...props.conversationIds]
  generating.value = true
  errorText.value = ''
  // §12.5: optimistic generating state + error state for these rows.
  notes.beginRun(runIds)
  try {
    // Spread out of Vue's reactive proxy — ipcRenderer.invoke cannot clone proxies.
    const result = await window.api.notes.generate({
      conversationIds: [...props.conversationIds],
      format: format.value,
      // §12.2: the dialog switch overrides the stored setting for THIS run.
      autoPush: autoPush.value
    })
    if (result.success) {
      const written = result.data.written as string[]
      const errs = (result.data.errors as string[]) || []
      // Settle per-conversation error state: missing sources stay red, the rest clear.
      notes.clearError(runIds)
      for (const e of errs) {
        const id = e.startsWith('CONVERSATION_NOT_FOUND: ') ? e.slice('CONVERSATION_NOT_FOUND: '.length) : ''
        if (id && runIds.includes(id)) {
          notes.markError(id, t('knowledgeNotes.dialog.conversationNotFound'))
        }
      }
      if (errs.length > 0) {
        // Partial failure / AI-JSON fallback — surface the codes (plan §4.4).
        ElMessage.warning(
          `${t('knowledgeNotes.dialog.success', { count: written.length, path: written[0] || '' })} — ${errs.join('; ')}`
        )
      } else {
        ElMessage.success(t('knowledgeNotes.dialog.success', { count: written.length, path: written[0] || '' }))
      }
      visible.value = false
      // Main records the note even on the JSON-fallback path — refresh the list badge.
      await notes.refreshDocMap(runIds)
      emit('generated')
    } else {
      const text = showError(result.error?.code, result.error?.message)
      for (const id of runIds) notes.markError(id, text)
    }
  } catch (err: any) {
    const text = showError(undefined, err?.message)
    for (const id of runIds) notes.markError(id, text)
  } finally {
    notes.endRun(runIds)
    generating.value = false
  }
}
</script>

<template>
  <!-- §12.1: cancel is not implemented — a run cannot be interrupted once started,
       so every way out of the dialog is disabled while it runs (title-bar close,
       mask click, ESC): dismissing it would only hide the progress mask while the
       main process keeps writing. -->
  <el-dialog
    v-model="visible"
    data-testid="generate-note-dialog"
    :title="t('knowledgeNotes.dialog.title')"
    width="520px"
    :close-on-click-modal="!generating"
    :close-on-press-escape="!generating"
    :show-close="!generating"
  >
    <div class="notes-dialog-body">
      <p class="notes-dialog-hint">
        {{ t('knowledgeNotes.dialog.sourceCount', { count: conversationIds.length }) }}
        <template v-if="sourceMessageCount != null">
          · {{ t('knowledgeNotes.dialog.sourceSize', { count: sourceMessageCount }) }}
        </template>
      </p>

      <el-form label-width="110px" @submit.prevent>
        <el-form-item :label="t('knowledgeNotes.dialog.formatLabel')">
          <el-radio-group v-model="format" :disabled="generating">
            <el-radio value="auto" data-testid="format-option-auto">{{ t('knowledgeNotes.formatOptions.auto') }}</el-radio>
            <el-radio value="brief" data-testid="format-option-brief">{{ t('knowledgeNotes.formatOptions.brief') }}</el-radio>
            <el-radio value="single" data-testid="format-option-single">{{ t('knowledgeNotes.formatOptions.single') }}</el-radio>
            <el-radio value="folder" data-testid="format-option-folder">{{ t('knowledgeNotes.formatOptions.folder') }}</el-radio>
          </el-radio-group>
          <div class="notes-dialog-tip">{{ t('knowledgeNotes.dialog.formatTip') }}</div>
        </el-form-item>

        <el-form-item :label="t('knowledgeNotes.dialog.targetDir')">
          <el-input :model-value="noteFolder || ''" readonly :placeholder="t('knowledgeNotes.dialog.targetDirPlaceholder')" />
          <div v-if="!noteFolder" class="notes-dialog-warn">{{ t('knowledgeNotes.dialog.folderRequired') }}</div>
        </el-form-item>

        <el-form-item :label="t('knowledgeNotes.dialog.autoPush')">
          <el-switch v-model="autoPush" :disabled="generating" />
          <div class="notes-dialog-tip">{{ t('knowledgeNotes.dialog.autoPushTip') }}</div>
        </el-form-item>
      </el-form>

      <!-- §12.4 progress mask: phase strip + el-progress + current phase label. -->
      <div v-if="generating" class="notes-progress-mask" data-testid="notes-progress-mask">
        <div class="notes-progress-steps">
          <span
            v-for="(p, i) in PHASES"
            :key="p"
            class="notes-progress-step"
            :class="{ active: i === currentPhaseIndex, done: i < currentPhaseIndex }"
            :data-testid="`notes-progress-step-${p}`"
          >
            <span class="notes-progress-dot" />
            {{ t(`knowledgeNotes.progressShort.${p}`) }}
          </span>
        </div>
        <el-progress
          :percentage="progressPercent"
          :indeterminate="!myProgress || myProgress.done === 0"
          :duration="2"
          :stroke-width="6"
        />
        <div class="notes-progress-label" data-testid="notes-progress-label">{{ progressLabel }}</div>
      </div>
    </div>

    <template #footer>
      <el-button data-testid="generate-note-preview" :loading="previewing" :disabled="generating" @click="handlePreview">
        {{ t('knowledgeNotes.dialog.preview') }}
      </el-button>
      <el-button @click="visible = false" :disabled="generating">{{ t('common.cancel') }}</el-button>
      <el-button data-testid="generate-note-confirm" type="primary" :loading="generating" :disabled="!noteFolder" @click="handleGenerate">
        {{ generating ? t('knowledgeNotes.dialog.generating') : t('knowledgeNotes.dialog.confirm') }}
      </el-button>
    </template>
  </el-dialog>

  <el-dialog v-model="previewVisible" data-testid="generate-note-preview-dialog" :title="t('knowledgeNotes.dialog.previewTitle')" width="680px">
    <p class="notes-dialog-hint">
      {{ t('knowledgeNotes.dialog.previewFormat', { format: t(`knowledgeNotes.formatOptions.${previewFormat}`) }) }}
    </p>
    <el-tabs v-if="previewFiles.length" v-model="previewActive">
      <el-tab-pane v-for="file in previewFiles" :key="file.rel_path" :label="file.rel_path" :name="file.rel_path">
        <pre class="notes-preview-body">{{ file.content }}</pre>
      </el-tab-pane>
    </el-tabs>
    <p v-else class="notes-dialog-warn">{{ t('knowledgeNotes.dialog.previewEmpty') }}</p>
  </el-dialog>
</template>

<style scoped>
.notes-dialog-body {
  position: relative;
}
.notes-progress-mask {
  position: absolute;
  inset: 0;
  z-index: 3;
  display: flex;
  flex-direction: column;
  justify-content: center;
  gap: 14px;
  padding: 24px;
  background: rgba(255, 255, 255, 0.94);
  border-radius: 4px;
}
.notes-progress-steps {
  display: flex;
  justify-content: space-between;
}
.notes-progress-step {
  display: flex;
  align-items: center;
  gap: 6px;
  color: #c0c4cc;
  font-size: 12px;
  transition: color 0.2s;
}
.notes-progress-step.active {
  color: #409eff;
  font-weight: 600;
}
.notes-progress-step.done {
  color: #67c23a;
}
.notes-progress-dot {
  width: 8px;
  height: 8px;
  border-radius: 50%;
  background: currentColor;
}
.notes-progress-label {
  text-align: center;
  color: #303133;
  font-size: 13px;
}
.notes-dialog-hint {
  margin: 0 0 16px;
  color: #606266;
  font-size: 13px;
}
.notes-dialog-tip {
  width: 100%;
  color: #909399;
  font-size: 12px;
  line-height: 1.5;
  margin-top: 4px;
}
.notes-dialog-warn {
  width: 100%;
  color: #e6a23c;
  font-size: 12px;
  margin-top: 4px;
}
.notes-preview-body {
  max-height: 420px;
  overflow: auto;
  margin: 0;
  padding: 12px;
  background: #f5f7fa;
  border-radius: 4px;
  font-size: 12px;
  line-height: 1.6;
  white-space: pre-wrap;
  word-break: break-word;
}
</style>
