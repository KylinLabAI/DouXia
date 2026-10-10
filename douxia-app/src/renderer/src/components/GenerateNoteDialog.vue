<script setup lang="ts">
import { ref, watch, computed } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '@/stores/settings'

const props = defineProps<{
  modelValue: boolean
  conversationIds: string[]
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
}>()

const { t } = useI18n()
const settings = useSettingsStore()

const generating = ref(false)
const format = ref<string>('auto')
const autoPush = ref(false)
const noteFolder = ref<string>('')

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

watch(
  () => props.modelValue,
  async (open) => {
    if (!open) return
    await settings.loadNoteSettings()
    noteFolder.value = settings.noteLocalFolder
    format.value = ['auto', 'single'].includes(settings.noteDefaultFormat)
      ? settings.noteDefaultFormat
      : 'auto'
    autoPush.value = settings.noteGitAutoPush
  }
)

const errorText = ref('')

async function handleGenerate() {
  if (!noteFolder.value) {
    ElMessage.error(t('knowledgeNotes.dialog.folderRequired'))
    return
  }
  generating.value = true
  errorText.value = ''
  try {
    // Spread out of Vue's reactive proxy — ipcRenderer.invoke cannot clone proxies.
    const result = await window.api.notes.generate({
      conversationIds: [...props.conversationIds],
      format: format.value
    })
    if (result.success) {
      const written = result.data.written as string[]
      const errs = (result.data.errors as string[]) || []
      if (errs.length > 0) {
        // Partial failure / AI-JSON fallback — surface the codes (plan §4.4).
        ElMessage.warning(
          `${t('knowledgeNotes.dialog.success', { count: written.length, path: written[0] || '' })} — ${errs.join('; ')}`
        )
      } else {
        ElMessage.success(t('knowledgeNotes.dialog.success', { count: written.length, path: written[0] || '' }))
      }
      visible.value = false
    } else {
      const code = result.error?.code
      const known: Record<string, string> = {
        NOTE_FOLDER_NOT_SET: t('knowledgeNotes.dialog.folderRequired'),
        AI_NOT_CONFIGURED: t('knowledgeNotes.dialog.aiNotConfigured'),
        CONVERSATION_NOT_FOUND: t('knowledgeNotes.dialog.conversationNotFound'),
        FORMAT_UNSUPPORTED: t('knowledgeNotes.dialog.formatUnsupported'),
        WRITE_FAILED: t('knowledgeNotes.dialog.writeFailed'),
        AI_ERROR: t('knowledgeNotes.dialog.aiFailed')
      }
      errorText.value = known[code as string] || result.error?.message || t('knowledgeNotes.dialog.aiFailed')
      ElMessage.error(errorText.value)
    }
  } catch (err: any) {
    errorText.value = err?.message || t('knowledgeNotes.dialog.aiFailed')
    ElMessage.error(errorText.value)
  } finally {
    generating.value = false
  }
}
</script>

<template>
  <el-dialog v-model="visible" data-testid="generate-note-dialog" :title="t('knowledgeNotes.dialog.title')" width="520px" :close-on-click-modal="!generating">
    <p class="notes-dialog-hint">
      {{ t('knowledgeNotes.dialog.sourceCount', { count: conversationIds.length }) }}
    </p>

    <el-form label-width="110px" @submit.prevent>
      <el-form-item :label="t('knowledgeNotes.dialog.formatLabel')">
        <el-radio-group v-model="format" :disabled="generating">
          <el-radio value="auto">{{ t('knowledgeNotes.formatOptions.auto') }}</el-radio>
          <el-radio value="single">{{ t('knowledgeNotes.formatOptions.single') }}</el-radio>
          <el-radio value="brief" disabled>{{ t('knowledgeNotes.formatOptions.brief') }}</el-radio>
          <el-radio value="folder" disabled>{{ t('knowledgeNotes.formatOptions.folder') }}</el-radio>
        </el-radio-group>
        <div class="notes-dialog-tip">{{ t('knowledgeNotes.dialog.phase1FormatTip') }}</div>
      </el-form-item>

      <el-form-item :label="t('knowledgeNotes.dialog.targetDir')">
        <el-input :model-value="noteFolder || ''" readonly :placeholder="t('knowledgeNotes.dialog.targetDirPlaceholder')" />
        <div v-if="!noteFolder" class="notes-dialog-warn">{{ t('knowledgeNotes.dialog.folderRequired') }}</div>
      </el-form-item>

      <el-form-item :label="t('knowledgeNotes.dialog.autoPush')">
        <el-switch v-model="autoPush" :disabled="generating" />
        <div class="notes-dialog-tip">{{ t('knowledgeNotes.dialog.autoPushPhase1Tip') }}</div>
      </el-form-item>
    </el-form>

    <template #footer>
      <el-button @click="visible = false" :disabled="generating">{{ t('common.cancel') }}</el-button>
      <el-button data-testid="generate-note-confirm" type="primary" :loading="generating" :disabled="!noteFolder" @click="handleGenerate">
        {{ generating ? t('knowledgeNotes.dialog.generating') : t('knowledgeNotes.dialog.confirm') }}
      </el-button>
    </template>
  </el-dialog>
</template>

<style scoped>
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
</style>
