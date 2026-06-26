<template>
  <div class="knowledge-cards">
    <div class="header">
      <h3>{{ $t('cards.title') }}</h3>
      <el-input
        v-model="searchQuery"
        :placeholder="$t('cards.searchPlaceholder')"
        clearable
        style="width: 240px"
        @input="debouncedFetch"
      />
    </div>

    <div class="cards-grid" v-loading="loading">
      <el-card
        v-for="card in cards"
        :key="card.id"
        class="card-item"
        shadow="hover"
        @click="openCard(card)"
      >
        <template #header>
          <div class="card-header">
            <span class="card-title">{{ card.title }}</span>
            <el-tag size="small" effect="plain">{{ card.card_type || $t('cards.note') }}</el-tag>
          </div>
        </template>
        <p class="card-summary">{{ card.content?.slice(0, 120) }}{{ (card.content?.length || 0) > 120 ? '...' : '' }}</p>
        <div class="card-meta">
          <span>{{ formatDate(card.created_at) }}</span>
        </div>
      </el-card>
    </div>

    <div v-if="cards.length === 0 && !loading" class="empty">
      <el-empty :description="$t('cards.empty')">
        <el-button type="primary" @click="$router.push('/manage')">{{ $t('cards.goExtract') }}</el-button>
      </el-empty>
    </div>

    <!-- Card Detail Dialog -->
    <el-dialog v-model="showDetail" :title="currentCard?.title" width="640" top="8vh">
      <div class="card-detail-content">
        <el-descriptions :column="2" border size="small" style="margin-bottom: 16px">
          <el-descriptions-item :label="$t('cards.type')">{{ currentCard?.card_type || $t('cards.note') }}</el-descriptions-item>
          <el-descriptions-item :label="$t('cards.createdAt')">{{ formatDate(currentCard?.created_at || '') }}</el-descriptions-item>
        </el-descriptions>
        <div class="card-body markdown-body" v-html="renderedContent"></div>
        <div v-if="currentCard?.source_ids" class="card-sources">
          <h4>{{ $t('cards.sourceConversations') }}</h4>
          <span>{{ currentCard.source_ids }}</span>
        </div>
      </div>
      <template #footer>
        <el-button @click="showDetail = false">{{ $t('cards.close') }}</el-button>
        <el-button type="primary" @click="handleExportCard">{{ $t('cards.exportMarkdown') }}</el-button>
        <el-popconfirm :title="$t('cards.confirmDelete')" @confirm="handleDeleteCard">
          <template #reference>
            <el-button type="danger">{{ $t('cards.delete') }}</el-button>
          </template>
        </el-popconfirm>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { marked } from 'marked'
import DOMPurify from 'dompurify'

interface KnowledgeCard {
  id: string
  title: string
  content: string
  card_type: string
  source_ids: string | null
  created_at: string
}

const { t } = useI18n()
const cards = ref<KnowledgeCard[]>([])
const loading = ref(false)
const searchQuery = ref('')
const showDetail = ref(false)
const currentCard = ref<KnowledgeCard | null>(null)

let fetchTimer: ReturnType<typeof setTimeout> | null = null

async function fetchCards() {
  loading.value = true
  try {
    const result = await window.api.cards.list({
      keyword: searchQuery.value || undefined
    })
    if (result.success) {
      cards.value = result.data.items || result.data
    }
  } finally {
    loading.value = false
  }
}

function debouncedFetch() {
  if (fetchTimer) clearTimeout(fetchTimer)
  fetchTimer = setTimeout(fetchCards, 300)
}

const renderedContent = computed(() => {
  if (!currentCard.value?.content) return ''
  const raw = marked.parse(currentCard.value.content, { async: false }) as string
  return DOMPurify.sanitize(raw)
})

function openCard(card: KnowledgeCard) {
  currentCard.value = card
  showDetail.value = true
}

async function handleExportCard() {
  if (!currentCard.value) return
  try {
    const result = await window.api.export.cardMarkdown(currentCard.value.id)
    if (result?.success && result.data?.filePath) {
      ElMessage.success(t('cards.exported') + ': ' + result.data.filePath)
    } else if (result?.success && !result.data?.filePath) {
      ElMessage.info(t('cards.exportCancelled'))
    } else {
      ElMessage.error(result?.error?.message || t('common.failed'))
    }
  } catch (err: any) {
    ElMessage.error(err.message)
  }
}

async function handleDeleteCard() {
  if (!currentCard.value) return
  const result = await window.api.cards.delete(currentCard.value.id)
  if (result.success) {
    showDetail.value = false
    ElMessage.success(t('cards.deleted'))
    fetchCards()
  }
}

function formatDate(dateStr: string): string {
  if (!dateStr) return ''
  return dateStr.replace('T', ' ').slice(0, 16)
}

onMounted(fetchCards)
</script>

<style scoped>
.knowledge-cards {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.cards-grid {
  display: grid;
  grid-template-columns: repeat(auto-fill, minmax(280px, 1fr));
  gap: 16px;
}

.card-item {
  cursor: pointer;
  transition: transform 0.2s;
}

.card-item:hover {
  transform: translateY(-2px);
}

.card-header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.card-title {
  font-weight: 600;
  font-size: 14px;
}

.card-summary {
  font-size: 13px;
  color: #606266;
  line-height: 1.6;
  margin: 0;
}

.card-meta {
  margin-top: 8px;
  font-size: 12px;
  color: #909399;
}

.card-detail-content {
  max-height: 60vh;
  overflow-y: auto;
}

.card-body {
  font-size: 14px;
  line-height: 1.8;
}

.markdown-body :deep(h1),
.markdown-body :deep(h2),
.markdown-body :deep(h3),
.markdown-body :deep(h4) {
  margin: 12px 0 8px;
  font-weight: 600;
}

.markdown-body :deep(h1) { font-size: 1.4em; }
.markdown-body :deep(h2) { font-size: 1.2em; }
.markdown-body :deep(h3) { font-size: 1.1em; }

.markdown-body :deep(p) {
  margin: 8px 0;
}

.markdown-body :deep(ul),
.markdown-body :deep(ol) {
  padding-left: 20px;
  margin: 8px 0;
}

.markdown-body :deep(li) {
  margin: 4px 0;
}

.markdown-body :deep(code) {
  background: #f5f7fa;
  padding: 2px 6px;
  border-radius: 3px;
  font-size: 13px;
}

.markdown-body :deep(pre) {
  background: #f5f7fa;
  padding: 12px;
  border-radius: 6px;
  overflow-x: auto;
  margin: 8px 0;
}

.markdown-body :deep(pre code) {
  background: none;
  padding: 0;
}

.markdown-body :deep(blockquote) {
  border-left: 3px solid #409eff;
  padding-left: 12px;
  margin: 8px 0;
  color: #606266;
}

.markdown-body :deep(table) {
  border-collapse: collapse;
  width: 100%;
  margin: 8px 0;
}

.markdown-body :deep(th),
.markdown-body :deep(td) {
  border: 1px solid #e4e7ed;
  padding: 6px 10px;
  text-align: left;
}

.markdown-body :deep(th) {
  background: #f5f7fa;
  font-weight: 600;
}

.markdown-body :deep(a) {
  color: #409eff;
  text-decoration: none;
}

.markdown-body :deep(hr) {
  border: none;
  border-top: 1px solid #e4e7ed;
  margin: 12px 0;
}

.card-sources {
  margin-top: 16px;
  padding-top: 12px;
  border-top: 1px solid #ebeef5;
}

.card-sources h4 {
  font-size: 13px;
  margin-bottom: 4px;
}

.empty {
  padding: 60px 0;
}
</style>
