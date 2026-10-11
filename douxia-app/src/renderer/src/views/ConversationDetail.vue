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
        <el-button @click="showGenerateNoteDialog = true">{{ $t('conversation.generateNote') }}</el-button>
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
    />
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import { Back, ArrowDown } from '@element-plus/icons-vue'
import { ElMessage } from 'element-plus'
import { marked } from 'marked'
import DOMPurify from 'dompurify'
import { localAttachmentUrl, isRenderableAttachment } from '../../../shared/message-attachments'
import type { Conversation, Message, MessageAttachment } from '@/stores/conversations'
import GenerateNoteDialog from '@/components/GenerateNoteDialog.vue'

const route = useRoute()
const { t } = useI18n()
const conversation = ref<Conversation | null>(null)
const messages = ref<Message[]>([])
const conversationTags = ref<any[]>([])
const loading = ref(false)
const summarizing = ref(false)
const extractingCard = ref(false)
const showGenerateNoteDialog = ref(false)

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

onMounted(loadDetail)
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
