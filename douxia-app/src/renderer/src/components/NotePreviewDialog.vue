<script setup lang="ts">
import { ref, computed, watch, reactive } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'
import { marked } from 'marked'
import DOMPurify from 'dompurify'

/** TODO-012: the slice of a NoteRow the preview dialog needs — kept structural
 *  so the component stays reusable outside ConversationDetail. */
export interface NotePreviewTarget {
  id: number
  title: string
  local_folder: string
  rel_paths: string[]
}

const props = defineProps<{
  modelValue: boolean
  note: NotePreviewTarget | null
}>()

const emit = defineEmits<{
  (e: 'update:modelValue', value: boolean): void
}>()

const { t } = useI18n()

const visible = computed({
  get: () => props.modelValue,
  set: (v: boolean) => emit('update:modelValue', v)
})

interface FileState {
  loading: boolean
  content: string | null
  /** Error code from notes:get-content, or 'NOT_TEXT' for binary content. */
  error: string | null
}

const files = reactive<Record<string, FileState>>({})
const activeRel = ref('')

const fileNames = computed(() => props.note?.rel_paths ?? [])
const activeState = computed<FileState | null>(() => files[activeRel.value] ?? null)

function isMarkdown(relPath: string): boolean {
  return /\.(md|markdown)$/i.test(relPath)
}

// Same pipeline as ConversationDetail's message rendering — the file content
// goes through sanitize BEFORE any v-html, never raw.
function renderMarkdown(content: string): string {
  const raw = marked.parse(content, { async: false }) as string
  return DOMPurify.sanitize(raw)
}

// Cheap binary sniff: a NUL byte never appears in UTF-8 text.
function isProbablyBinary(content: string): boolean {
  return content.includes('\u0000')
}

function errorText(code: string | null): string {
  // TODO-009: a hand-deleted file keeps its regenerate guidance (same key the
  // detail page's noteMissingText maps to).
  if (code === 'FILE_MISSING') return t('knowledgeNotes.history.fileMissing')
  if (code === 'TOO_LARGE') return t('knowledgeNotes.preview.tooLarge')
  if (code === 'NOT_TEXT') return t('knowledgeNotes.preview.notText')
  if (code === 'READ_FAILED') return t('knowledgeNotes.preview.readFailed')
  return t('knowledgeNotes.preview.loadFailed')
}

async function loadFile(relPath: string) {
  const note = props.note
  if (!note || !relPath) return
  // One entry per file for the dialog's lifetime (wiped on close): loading,
  // loaded, or errored — a fresh entry is the only trigger to fetch. An
  // optional-chained `?.content !== null` would be TRUE for a missing entry
  // (undefined !== null) and skip the first load entirely.
  if (files[relPath]) return
  files[relPath] = { loading: true, content: null, error: null }
  try {
    const r = await window.api.notes.getContent(note.id, relPath)
    if (!r.success) {
      const code = r.error?.code as string | undefined
      files[relPath] = { loading: false, content: null, error: code ?? 'READ_FAILED' }
      ElMessage.error(errorText(code ?? 'READ_FAILED'))
      return
    }
    const content: string = r.data?.content ?? ''
    if (isProbablyBinary(content)) {
      files[relPath] = { loading: false, content: null, error: 'NOT_TEXT' }
      return
    }
    files[relPath] = { loading: false, content, error: null }
  } catch (err: any) {
    files[relPath] = { loading: false, content: null, error: 'READ_FAILED' }
    ElMessage.error(err?.message || t('knowledgeNotes.preview.readFailed'))
  }
}

watch(
  () => props.modelValue,
  (open) => {
    if (!open) {
      activeRel.value = ''
      for (const k of Object.keys(files)) delete files[k]
      return
    }
    activeRel.value = props.note?.rel_paths[0] ?? ''
    if (activeRel.value) loadFile(activeRel.value)
  }
)

function onTabChange(name: string | number) {
  activeRel.value = String(name)
  loadFile(activeRel.value)
}

// The old external-open behaviour survives as the in-dialog fallback.
async function openExternal() {
  const note = props.note
  const rel = activeRel.value
  if (!note || !rel) return
  try {
    const r = await window.api.notes.openFile(note.id, rel)
    if (!r.success) ElMessage.error(r.error?.message || t('knowledgeNotes.history.openFileFailed'))
  } catch (err: any) {
    ElMessage.error(err?.message || t('knowledgeNotes.history.openFileFailed'))
  }
}
</script>

<template>
  <el-dialog
    v-model="visible"
    data-testid="note-preview-dialog"
    :title="note?.title || t('knowledgeNotes.preview.title')"
    width="720px"
  >
    <el-tabs v-if="fileNames.length > 1" v-model="activeRel" @tab-change="onTabChange">
      <el-tab-pane
        v-for="rel in fileNames"
        :key="rel"
        :label="rel.split(/[\\/]/).pop()"
        :name="rel"
      />
    </el-tabs>

    <div v-loading="activeState?.loading" class="note-preview-body-wrap">
      <div v-if="activeState?.error" class="note-preview-error" data-testid="note-preview-error">
        <p class="note-preview-error-text">{{ errorText(activeState.error) }}</p>
        <p v-if="note" class="note-preview-hint">{{ note.local_folder }}</p>
        <el-button size="small" data-testid="note-preview-open-external" @click="openExternal">
          {{ t('knowledgeNotes.preview.openExternally') }}
        </el-button>
      </div>
      <!-- `!= null` (loose) covers both null state and null content; it also
           narrows activeState for the template below — `?. !== null` would not. -->
      <template v-else-if="activeState?.content != null">
        <p class="note-preview-hint">
          {{ note?.local_folder ? `${note.local_folder} · ${activeRel}` : activeRel }}
        </p>
        <div
          v-if="isMarkdown(activeRel)"
          class="note-preview-markdown"
          data-testid="note-preview-markdown"
          v-html="renderMarkdown(activeState.content)"
        />
        <pre v-else class="note-preview-text" data-testid="note-preview-text">{{
          activeState.content
        }}</pre>
      </template>
    </div>
  </el-dialog>
</template>

<style scoped>
.note-preview-body-wrap {
  min-height: 120px;
}
.note-preview-hint {
  margin: 0 0 8px;
  color: #909399;
  font-size: 12px;
  word-break: break-all;
}
.note-preview-error {
  display: flex;
  flex-direction: column;
  align-items: flex-start;
  gap: 8px;
  padding: 8px 0;
}
.note-preview-error-text {
  margin: 0;
  color: #e6a23c;
  font-size: 13px;
  line-height: 1.6;
}
.note-preview-markdown {
  max-height: 420px;
  overflow: auto;
  padding: 12px;
  background: #f5f7fa;
  border-radius: 4px;
  font-size: 13px;
  line-height: 1.7;
  word-break: break-word;
}
.note-preview-markdown :deep(h1),
.note-preview-markdown :deep(h2),
.note-preview-markdown :deep(h3) {
  margin: 0.4em 0;
}
.note-preview-markdown :deep(pre) {
  margin: 0.5em 0;
  padding: 10px;
  background: #eef1f6;
  border-radius: 4px;
  overflow: auto;
}
.note-preview-markdown :deep(table) {
  border-collapse: collapse;
}
.note-preview-markdown :deep(th),
.note-preview-markdown :deep(td) {
  border: 1px solid #dcdfe6;
  padding: 4px 8px;
}
.note-preview-text {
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
