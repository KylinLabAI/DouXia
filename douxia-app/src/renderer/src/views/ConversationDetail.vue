<template>
  <div class="conversation-detail">
    <div class="detail-header">
      <el-button text @click="$router.back()">
        <el-icon><Back /></el-icon> {{ $t('conversation.back') }}
      </el-button>
      <h2>{{ conversation?.title || $t('conversation.untitled') }}</h2>
      <div class="actions">
        <el-dropdown trigger="click" @command="handleExport">
          <el-button>{{ $t('conversation.export') }} <el-icon class="el-icon--right"><ArrowDown /></el-icon></el-button>
          <template #dropdown>
            <el-dropdown-menu>
              <el-dropdown-item command="markdown">Markdown</el-dropdown-item>
              <el-dropdown-item command="html">HTML</el-dropdown-item>
              <el-dropdown-item command="pdf">PDF</el-dropdown-item>
            </el-dropdown-menu>
          </template>
        </el-dropdown>
        <el-button @click="handleSummarize" :loading="summarizing">{{ $t('conversation.aiSummary') }}</el-button>
        <el-button @click="handleExtractCard" :loading="extractingCard">{{ $t('conversation.extractCard') }}</el-button>
        <el-button @click="showGenerateNoteDialog = true" :disabled="detailGenerating">{{ $t('conversation.generateNote') }}</el-button>
      </div>
    </div>

    <!-- Meta Info -->
    <div class="meta-row" v-if="conversation">
      <el-tag v-for="tag in conversationTags" :key="tag.id" size="small" :color="tag.color" effect="light" style="margin-right: 4px">
        {{ tag.name }}
      </el-tag>
      <span class="meta-text">{{ formatDate(conversation.created_at) }}</span>
      <span class="meta-text">{{ messages.length }} {{ $t('conversation.messages') }}</span>
      <el-tag :type="statusType(conversation.status)" size="small">{{ statusLabel(conversation.status) }}</el-tag>
    </div>

    <!-- Summary -->
    <el-card v-if="conversation?.summary" class="summary-card" shadow="never">
      <template #header>{{ $t('conversation.aiSummary') }}</template>
      <p>{{ conversation.summary }}</p>
    </el-card>

    <!-- §12.3 已生成知识笔记 -->
    <el-card
      v-if="noteRows.length > 0 || detailGenerating || detailError"
      class="notes-block"
      shadow="never"
      data-testid="detail-notes-block"
    >
      <template #header>
        {{ $t('conversation.notesBlockTitle') }}
        <span v-if="noteRows.length" class="notes-block-count">
          {{ $t('knowledgeNotes.state.noteCount', { count: noteRows.length }) }}
        </span>
      </template>

      <div v-if="detailGenerating" class="notes-block-row" data-testid="detail-notes-generating">
        <el-icon class="is-loading"><Loading /></el-icon>
        {{ $t('knowledgeNotes.state.generating') }}
      </div>

      <div
        v-else-if="detailError"
        class="notes-block-row notes-block-error"
        data-testid="detail-notes-error"
      >
        <span>{{ detailError }}</span>
        <el-button
          size="small"
          type="primary"
          data-testid="detail-notes-retry"
          @click="showGenerateNoteDialog = true"
        >
          {{ $t('knowledgeNotes.state.retry') }}
        </el-button>
      </div>

      <div
        v-for="note in noteRows"
        :key="note.id"
        class="notes-block-row note-item"
        data-testid="detail-note-item"
      >
        <div class="note-item-main">
          <span class="note-item-title" data-testid="detail-note-title">{{ note.title }}</span>
          <el-tag size="small" type="info">{{ $t(`knowledgeNotes.formatOptions.${note.format}`) }}</el-tag>
          <el-tag v-if="note.outdated" size="small" type="warning" data-testid="detail-note-outdated">
            {{ $t('knowledgeNotes.state.outdated') }}
          </el-tag>
          <span class="meta-text">{{ formatDate(note.created_at) }}</span>
          <!-- TODO-011: complete path — file name for single docs, full folder for collections; ellipsis + full-path tooltip. -->
          <span
            class="note-item-path"
            data-testid="detail-note-path"
            :title="noteDisplayPath(note)"
          >{{ noteDisplayPath(note) }}</span>
        </div>
        <div class="note-item-actions">
          <el-button size="small" @click="openNoteFolder(note)">{{ $t('knowledgeNotes.history.openFolder') }}</el-button>
          <el-button size="small" data-testid="detail-note-preview" @click="previewNoteFile(note)">{{ $t('knowledgeNotes.state.preview') }}</el-button>
          <el-button
            size="small"
            data-testid="detail-note-regenerate"
            :loading="regeneratingId === note.id"
            :disabled="detailGenerating"
            @click="regenerateNote(note)"
          >
            {{ $t('knowledgeNotes.history.regenerate') }}
          </el-button>
          <el-button size="small" type="danger" @click="deleteNoteRecord(note)">{{ $t('knowledgeNotes.history.deleteRecord') }}</el-button>
        </div>
      </div>
    </el-card>

    <!-- Messages -->
    <div class="messages" v-loading="loading">
      <div
        v-for="msg in messages"
        :key="msg.id"
        :class="['message', msg.role]"
      >
        <div class="message-role">{{ msg.role === 'user' ? $t('conversation.user') : getAssistantName(conversation?.vendor) }}</div>
        <div class="message-content" v-html="renderMarkdown(msg.content)"></div>
        <!-- 图片/视频附件（TODO-001）：本地导入的走 douxia-media:// 协议，链接型直接用原链接渲染 -->
        <div class="message-attachments" v-if="msg.attachments && msg.attachments.length">
          <template v-for="att in msg.attachments" :key="att.id">
            <img
              v-if="att.type === 'image' && isRenderableAttachment(att)"
              class="attachment-image"
              :src="attachmentSrc(att)"
              :alt="$t('conversation.attachmentImage')"
              loading="lazy"
            />
            <video
              v-else-if="att.type === 'video' && isRenderableAttachment(att)"
              class="attachment-video"
              :src="attachmentSrc(att)"
              controls
              preload="metadata"
            ></video>
          </template>
        </div>
      </div>
    </div>

    <!-- Generate Knowledge Note Dialog -->
    <GenerateNoteDialog
      v-model="showGenerateNoteDialog"
      :conversation-ids="[route.params.id as string]"
      :source-message-count="messages.length"
      @generated="onNotesGenerated"
    />

    <!-- TODO-012: in-app Markdown preview — notes:open-file stays as the dialog's fallback. -->
    <NotePreviewDialog v-model="showNotePreviewDialog" :note="previewNoteRow" />
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Back, ArrowDown, Loading } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { localAttachmentUrl, isRenderableAttachment } from '../../../shared/message-attachments'
import { noteDisplayPath } from '../../../shared/note-path'
import type { Conversation, Message, MessageAttachment } from '@/stores/conversations'
import GenerateNoteDialog from '@/components/GenerateNoteDialog.vue'
import NotePreviewDialog from '@/components/NotePreviewDialog.vue'
import { useNotesStore } from '@/stores/notes'

const route = useRoute()
const { t } = useI18n()
const conversation = ref<Conversation | null>(null)
const messages = ref<Message[]>([])
const conversationTags = ref<any[]>([])
const loading = ref(false)
const summarizing = ref(false)
const extractingCard = ref(false)
const showGenerateNoteDialog = ref(false)
const notes = useNotesStore()

// §12.3 notes block — rows come from notes:list-by-conversation (with outdated).
interface NoteRow {
  id: number
  title: string
  format: string
  local_folder: string
  rel_paths: string[]
  created_at: string
  outdated: boolean
  source_conversation_ids: string[]
}

const noteRows = ref<NoteRow[]>([])
const regeneratingId = ref<number | null>(null)
const conversationId = computed(() => route.params.id as string)
const detailGenerating = computed(() => !!notes.generatingMap[conversationId.value])
const detailError = computed(() => notes.errorMap[conversationId.value] || '')

async function loadNotesBlock() {
  try {
    const result = await window.api.notes.listByConversation(conversationId.value)
    if (result.success && result.data) noteRows.value = result.data.items || []
  } catch {
    // The block must never break the detail page — it stays hidden/empty.
  }
}

async function onNotesGenerated() {
  await Promise.all([loadNotesBlock(), notes.refreshDocMap([conversationId.value])])
}

// TODO-009: a hand-deleted note file/folder is a normal user action — map the
// dedicated missing-path codes to actionable Chinese guidance (points at
// 「重新生成」) instead of leaking shell.openPath's raw English error. Any other
// error code returns null so each call site keeps its existing handling.
function noteMissingText(error: { code?: string } | undefined): string | null {
  if (error?.code === 'FILE_MISSING') return t('knowledgeNotes.history.fileMissing')
  if (error?.code === 'FOLDER_MISSING') return t('knowledgeNotes.history.folderMissing')
  return null
}

function openNoteFolder(note: NoteRow) {
  window.api.notes.openFolder(note.id).then((r: any) => {
    if (!r.success)
      ElMessage.error(noteMissingText(r.error) || t('knowledgeNotes.history.openFailed'))
  })
}

// §12.3 「预览」(TODO-012): open the in-app dialog — it reads the file via
// notes:get-content and renders Markdown itself. notes:open-file survives as
// the dialog's fallback entry, so its error branch lives there now; this call
// site only guards the "no file recorded" case.
const showNotePreviewDialog = ref(false)
const previewNoteRow = ref<NoteRow | null>(null)

function previewNoteFile(note: NoteRow) {
  if (!note.rel_paths.length) {
    // No file on record — same regenerate guidance the dialog shows for a
    // hand-deleted file (TODO-009 copy, unchanged).
    ElMessage.error(t('knowledgeNotes.history.fileMissing'))
    return
  }
  previewNoteRow.value = note
  showNotePreviewDialog.value = true
}

async function regenerateNote(note: NoteRow) {
  if (regeneratingId.value != null) return
  regeneratingId.value = note.id
  const ids = [...note.source_conversation_ids]
  notes.beginRun(ids)
  try {
    const r = await window.api.notes.regenerate(note.id)
    if (r.success) {
      const errs = (r.data?.errors as string[]) || []
      const msg = t('knowledgeNotes.history.regenerateDone', {
        count: (r.data?.written as string[])?.length ?? 0,
        path: (r.data?.written as string[])[0] || ''
      })
      if (errs.length > 0) ElMessage.warning(`${msg} — ${errs.join('; ')}`)
      else ElMessage.success(msg)
      notes.clearError(ids)
      await Promise.all([loadNotesBlock(), notes.refreshDocMap(ids)])
    } else {
      const text = r.error?.message || t('knowledgeNotes.history.regenerateFailed')
      ElMessage.error(text)
      for (const id of ids) notes.markError(id, text)
    }
  } catch (err: any) {
    const text = err?.message || t('knowledgeNotes.history.regenerateFailed')
    ElMessage.error(text)
    for (const id of ids) notes.markError(id, text)
  } finally {
    notes.endRun(ids)
    regeneratingId.value = null
  }
}

async function deleteNoteRecord(note: NoteRow) {
  try {
    await ElMessageBox.confirm(
      t('knowledgeNotes.history.confirmDelete'),
      t('knowledgeNotes.history.title')
    )
  } catch {
    return
  }
  try {
    const r = await window.api.notes.deleteRecord(note.id)
    if (r.success) {
      ElMessage.success(t('knowledgeNotes.history.deleted'))
      await Promise.all([loadNotesBlock(), notes.refreshDocMap(note.source_conversation_ids)])
    } else {
      ElMessage.error(r.error?.message || t('knowledgeNotes.history.deleteFailed'))
    }
  } catch (err: any) {
    ElMessage.error(err?.message || t('knowledgeNotes.history.deleteFailed'))
  }
}

// Map vendor ID to display name for assistant role
const vendorDisplayNames: Record<string, string> = {
  doubao: '🤖 豆包',
  deepseek: '🤖 DeepSeek',
  yuanbao: '🤖 元宝',
  gpt: '🤖 GPT'
}

function getAssistantName(vendor?: string): string {
  if (!vendor) return t('conversation.assistant')
  return vendorDisplayNames[vendor] || `🤖 ${vendor}`
}

async function loadDetail() {
  loading.value = true
  try {
    const id = route.params.id as string
    const result = await window.api.conversations.get(id)
    if (result.success) {
      conversation.value = result.data
      messages.value = result.data.messages
      conversationTags.value = result.data.tags || []
    }
  } finally {
    loading.value = false
  }
}

async function handleExport(command: string) {
  if (!conversation.value) return
  const id = conversation.value.id
  let result: any
  try {
    switch (command) {
      case 'markdown':
        result = await window.api.export.markdown(id)
        break
      case 'html':
        result = await window.api.export.html(id)
        break
      case 'pdf':
        result = await window.api.export.pdf(id)
        break
    }
    if (result?.success && result.data?.filePath) {
      ElMessage.success(t('conversation.exportSuccess', { path: result.data.filePath }))
    } else if (result?.success && !result.data?.filePath) {
      ElMessage.info(t('conversation.exportCancelled'))
    } else {
      ElMessage.error(t('conversation.exportFailed', { msg: result?.error?.message || t('common.unknown') }))
    }
  } catch (err: any) {
    ElMessage.error(t('conversation.exportFailed', { msg: err.message }))
  }
}

async function handleSummarize() {
  if (!conversation.value) return
  summarizing.value = true
  try {
    const result = await window.api.ai.summarize(conversation.value.id)
    if (result.success) {
      conversation.value.summary = result.data.summary
      ElMessage.success(t('conversation.summaryGenerated'))
    } else {
      ElMessage.warning(result.error?.message || t('conversation.summaryFailed'))
    }
  } finally {
    summarizing.value = false
  }
}

async function handleExtractCard() {
  if (!conversation.value) return
  extractingCard.value = true
  try {
    const result = await window.api.ai.extractKnowledge([conversation.value.id])
    if (result.success) {
      ElMessage.success(t('conversation.cardGenerated', { title: result.data.title }))
    } else {
      ElMessage.warning(result.error?.message || t('conversation.cardFailed'))
    }
  } finally {
    extractingCard.value = false
  }
}

function renderMarkdown(content: string): string {
  const raw = marked.parse(content, { async: false }) as string
  return DOMPurify.sanitize(raw)
}

/**
 * 附件地址（TODO-001）：本地导入的文件经 douxia-media:// 协议读取，
 * 链接型直接用平台原始 URL 渲染（不下载数据）。
 */
function attachmentSrc(att: MessageAttachment): string {
  if (att.source === 'local' && att.local_path) return localAttachmentUrl(att.local_path)
  return att.url || ''
}

function formatDate(dateStr: string): string {
  if (!dateStr) return ''
  return dateStr.replace('T', ' ').slice(0, 16)
}

function statusLabel(status: string): string {
  return t(`status.${status}`) || status
}

function statusType(status: string): '' | 'success' | 'warning' | 'danger' | 'info' {
  const map: Record<string, '' | 'success' | 'warning' | 'danger' | 'info'> = {
    active: 'success',
    expired: 'info',
    pending: 'warning',
    archived: '',
    deleted: 'danger'
  }
  return map[status] || ''
}

onMounted(() => {
  loadDetail()
  loadNotesBlock()
  notes.ensureListener()
})
</script>

<style scoped>
.conversation-detail {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.detail-header {
  display: flex;
  align-items: center;
  gap: 12px;
}

.detail-header h2 {
  flex: 1;
  font-size: 18px;
  margin: 0;
}

.actions {
  display: flex;
  gap: 8px;
}

.meta-row {
  display: flex;
  align-items: center;
  gap: 8px;
}

.meta-text {
  font-size: 12px;
  color: #909399;
}

.summary-card {
  background: #f0f9eb;
}

.notes-block-count {
  margin-left: 8px;
  font-size: 12px;
  font-weight: normal;
  color: #909399;
}

.notes-block-row {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 6px 0;
  font-size: 13px;
}

.notes-block-error {
  color: #f56c6c;
  justify-content: space-between;
}

.note-item {
  flex-direction: column;
  align-items: stretch;
  gap: 6px;
  padding: 10px 0;
  border-bottom: 1px solid #ebeef5;
}

.note-item:last-child {
  border-bottom: none;
}

.note-item-main {
  display: flex;
  align-items: center;
  gap: 8px;
  flex-wrap: wrap;
}

.note-item-title {
  font-weight: 600;
  color: #303133;
}

.note-item-path {
  font-size: 12px;
  color: #909399;
  min-width: 0;
  max-width: 100%;
  white-space: nowrap;
  overflow: hidden;
  text-overflow: ellipsis;
}

.note-item-actions {
  display: flex;
  gap: 8px;
}

.messages {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.message {
  padding: 12px 16px;
  border-radius: 8px;
}

.message.user {
  background: #ecf5ff;
  margin-left: 40px;
}

.message.assistant {
  background: #fff;
  border: 1px solid #e4e7ed;
  margin-right: 40px;
}

.message-role {
  font-size: 12px;
  color: #909399;
  margin-bottom: 6px;
}

.message-content {
  font-size: 14px;
  line-height: 1.6;
  word-break: break-word;
}

.message-content :deep(pre) {
  background: #f5f7fa;
  padding: 12px;
  border-radius: 6px;
  overflow-x: auto;
}

.message-content :deep(code) {
  font-family: 'Consolas', 'Monaco', monospace;
  font-size: 13px;
}

.message-content :deep(p) {
  margin: 0 0 8px;
}

.message-content :deep(ul), .message-content :deep(ol) {
  padding-left: 20px;
  margin: 0 0 8px;
}

.message-attachments {
  display: flex;
  flex-wrap: wrap;
  gap: 8px;
  margin-top: 8px;
}

.attachment-image {
  max-width: 320px;
  max-height: 320px;
  object-fit: contain;
  border-radius: 6px;
  border: 1px solid #e4e7ed;
  background: #fff;
}

.attachment-video {
  max-width: 480px;
  border-radius: 6px;
  border: 1px solid #e4e7ed;
  background: #000;
}
</style>
