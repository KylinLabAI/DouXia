<template>
  <div class="knowledge-notes" data-testid="knowledge-notes">
    <div class="header">
      <h3>{{ $t('knowledgeNotes.history.title') }}</h3>
      <div class="header-right">
        <span class="total">{{ $t('knowledgeNotes.history.total', { count: total }) }}</span>
        <el-button size="small" @click="load">{{ $t('knowledgeNotes.history.refresh') }}</el-button>
      </div>
    </div>

    <el-table v-loading="loading" :data="notes" class="notes-table">
      <el-table-column
        prop="title"
        :label="$t('knowledgeNotes.history.columnTitle')"
        min-width="180"
        show-overflow-tooltip
      />
      <el-table-column :label="$t('knowledgeNotes.history.columnFormat')" width="96">
        <template #default="{ row }">
          <el-tag size="small" effect="plain" data-testid="note-format">
            {{ $t(`knowledgeNotes.formatOptions.${row.format}`) }}
          </el-tag>
          <el-tag
            v-if="row.outdated"
            size="small"
            type="warning"
            data-testid="note-outdated"
            style="margin-top: 4px"
          >
            {{ $t('knowledgeNotes.state.outdated') }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column :label="$t('knowledgeNotes.history.columnFiles')" width="80" align="center">
        <template #default="{ row }">{{ (row.rel_paths || []).length }}</template>
      </el-table-column>
      <el-table-column :label="$t('knowledgeNotes.history.columnSources')" width="96" align="center">
        <template #default="{ row }">{{ (row.source_conversation_ids || []).length }}</template>
      </el-table-column>
      <!-- TODO-011: render the COMPLETE path (file name for single docs, full
           folder for collections); show-overflow-tooltip keeps the cell
           ellipsized and shows the full text on hover. -->
      <el-table-column
        :label="$t('knowledgeNotes.history.columnFolder')"
        min-width="160"
        show-overflow-tooltip
      >
        <template #default="{ row }">
          {{ noteDisplayPath(row) }}
        </template>
      </el-table-column>
      <el-table-column prop="created_at" :label="$t('knowledgeNotes.history.columnTime')" width="170" />
      <el-table-column
        :label="$t('knowledgeNotes.history.columnActions')"
        width="240"
        fixed="right"
      >
        <template #default="{ row }">
          <el-button size="small" text data-testid="note-open-folder" @click="openFolder(row)">
            {{ $t('knowledgeNotes.history.openFolder') }}
          </el-button>
          <el-button
            size="small"
            text
            type="primary"
            data-testid="note-regenerate"
            :loading="regeneratingId === row.id"
            @click="regenerate(row)"
          >
            {{ $t('knowledgeNotes.history.regenerate') }}
          </el-button>
          <el-popconfirm
            :title="$t('knowledgeNotes.history.confirmDelete')"
            @confirm="remove(row)"
          >
            <template #reference>
              <el-button size="small" text type="danger" data-testid="note-delete">
                {{ $t('knowledgeNotes.history.deleteRecord') }}
              </el-button>
            </template>
          </el-popconfirm>
        </template>
      </el-table-column>
    </el-table>

    <div v-if="notes.length === 0 && !loading" class="empty">
      <el-empty :description="$t('knowledgeNotes.history.empty')">
        <el-button type="primary" @click="$router.push('/manage')">
          {{ $t('knowledgeNotes.history.goGenerate') }}
        </el-button>
      </el-empty>
    </div>

    <el-pagination
      v-if="total > pageSize"
      v-model:current-page="page"
      :page-size="pageSize"
      :total="total"
      layout="prev, pager, next"
      class="pager"
      @current-change="load"
    />
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { useNotesStore } from '@/stores/notes'
import { noteDisplayPath } from '../../../shared/note-path'

interface GeneratedNote {
  id: number
  title: string
  format: 'brief' | 'single' | 'folder'
  local_folder: string
  rel_paths: string[]
  source_conversation_ids: string[]
  created_at: string
  /** §12.5 — source conversations changed since this note was generated. */
  outdated: boolean
}

const { t } = useI18n()

// Named to avoid clashing with the local `notes` row list below.
const notesStore = useNotesStore()

const notes = ref<GeneratedNote[]>([])
const total = ref(0)
const page = ref(1)
const pageSize = 50
const loading = ref(false)
const regeneratingId = ref<number | null>(null)

function messageOf(result: any, fallback: string): string {
  return result?.error?.message || fallback
}

// TODO-009: hand-deleted on-disk note → actionable Chinese guidance (points at
// 「重新生成」); null for any other code so messageOf keeps its existing behavior.
function noteMissingText(error: { code?: string } | undefined): string | null {
  if (error?.code === 'FILE_MISSING') return t('knowledgeNotes.history.fileMissing')
  if (error?.code === 'FOLDER_MISSING') return t('knowledgeNotes.history.folderMissing')
  return null
}

async function load() {
  loading.value = true
  try {
    const result = await window.api.notes.list({ page: page.value, pageSize })
    if (result.success) {
      const items = result.data.items || []
      total.value = result.data.total || 0
      // A delete on the last page can leave it empty — fall back to page 1.
      if (items.length === 0 && page.value > 1) {
        page.value = 1
        await load()
        return
      }
      notes.value = items
    } else {
      ElMessage.error(messageOf(result, t('knowledgeNotes.history.loadFailed')))
    }
  } catch (err: any) {
    ElMessage.error(err?.message || t('knowledgeNotes.history.loadFailed'))
  } finally {
    loading.value = false
  }
}

async function openFolder(row: GeneratedNote) {
  const result = await window.api.notes.openFolder(row.id)
  if (!result.success) {
    ElMessage.error(
      noteMissingText(result.error) || messageOf(result, t('knowledgeNotes.history.openFailed'))
    )
  }
}

async function regenerate(row: GeneratedNote) {
  regeneratingId.value = row.id
  const ids = [...row.source_conversation_ids]
  // §12.4/§12.5 — drive the shared generating/error/badge state like the dialog does.
  notesStore.beginRun(ids)
  try {
    const result = await window.api.notes.regenerate(row.id)
    if (result.success) {
      const written: string[] = result.data.written || []
      ElMessage.success(
        t('knowledgeNotes.history.regenerateDone', { count: written.length, path: written[0] || '' })
      )
      notesStore.clearError(ids)
      await load()
    } else {
      const text = messageOf(result, t('knowledgeNotes.history.regenerateFailed'))
      ElMessage.error(text)
      for (const id of ids) notesStore.markError(id, text)
    }
  } catch (err: any) {
    const text = err?.message || t('knowledgeNotes.history.regenerateFailed')
    ElMessage.error(text)
    for (const id of ids) notesStore.markError(id, text)
  } finally {
    notesStore.endRun(ids)
    await notesStore.refreshDocMap(ids)
    regeneratingId.value = null
  }
}

async function remove(row: GeneratedNote) {
  const result = await window.api.notes.deleteRecord(row.id)
  if (result.success) {
    ElMessage.success(t('knowledgeNotes.history.deleted'))
    await Promise.all([load(), notesStore.refreshDocMap(row.source_conversation_ids)])
  } else {
    ElMessage.error(messageOf(result, t('knowledgeNotes.history.deleteFailed')))
  }
}

onMounted(() => {
  load()
  notesStore.ensureListener()
})
</script>

<style scoped>
.knowledge-notes {
  padding: 16px;
  height: 100%;
  display: flex;
  flex-direction: column;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
  margin-bottom: 12px;
}

.header h3 {
  margin: 0;
  font-size: 16px;
}

.header-right {
  display: flex;
  align-items: center;
  gap: 12px;
}

.total {
  color: #909399;
  font-size: 13px;
}

.notes-table {
  flex: 1;
}

.pager {
  margin-top: 12px;
  justify-content: flex-end;
}

.empty {
  flex: 1;
  display: flex;
  align-items: center;
  justify-content: center;
}
</style>
