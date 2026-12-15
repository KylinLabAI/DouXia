<template>
  <div class="conversation-list">
    <!-- Toolbar -->
    <div class="toolbar">
      <template v-if="store.filterStatus !== 'deleted' && store.filterStatus !== 'archived'">
        <el-input
          v-model="searchKeyword"
          :placeholder="$t('conversationList.searchPlaceholder')"
          clearable
          :prefix-icon="Search"
          style="width: 280px"
          @input="handleSearch"
        />
        <el-date-picker
          v-model="dateRange"
          type="daterange"
          :range-separator="$t('conversationList.dateRangeSeparator')"
          :start-placeholder="$t('conversationList.startDate')"
          :end-placeholder="$t('conversationList.endDate')"
          format="YYYY-MM-DD"
          value-format="YYYY-MM-DD"
          style="width: 260px"
          @change="handleFilter"
        />
        <el-select
          v-model="store.filterStatus"
          :placeholder="$t('conversationList.status')"
          clearable
          style="width: 120px"
          @change="handleFilter"
        >
          <el-option :label="$t('status.active')" value="active" />
          <el-option :label="$t('status.archived')" value="archived" />
          <el-option :label="$t('status.deleted')" value="deleted" />
        </el-select>
        <el-select
          v-model="store.filterVendor"
          :placeholder="$t('conversationList.platform')"
          clearable
          style="width: 120px"
          @change="handleFilter"
        >
          <el-option v-for="v in vendorList" :key="v.name" :label="v.displayName" :value="v.name" />
        </el-select>
        <el-select
          v-model="store.filterGroup"
          data-testid="group-filter"
          :placeholder="$t('conversationList.group')"
          clearable
          style="width: 160px"
          @change="handleFilter"
        >
          <el-option
            v-for="g in store.groups"
            :key="g.group_name"
            :label="`${g.group_name} (${g.count})`"
            :value="g.group_name"
          />
        </el-select>
        <el-select
          v-model="store.filterTagIds"
          :placeholder="$t('conversationList.tags')"
          clearable
          multiple
          collapse-tags
          style="width: 200px"
          @change="handleFilter"
        >
          <el-option v-for="tag in tagStore.tags" :key="tag.id" :label="tag.name" :value="tag.id" />
        </el-select>
        <div class="spacer" />
        <el-radio-group v-model="importMode" size="small" :disabled="importing">
          <el-radio-button value="full">{{ $t('conversationList.importModeFull') }}</el-radio-button>
          <el-radio-button value="titles">{{ $t('conversationList.importModeTitles') }}</el-radio-button>
          <el-radio-button value="messages">{{ $t('conversationList.importModeMessages') }}</el-radio-button>
        </el-radio-group>
        <el-button type="success" @click="handleImportAll" :loading="importing">
          {{ $t('conversationList.importHistory') }}
        </el-button>
      </template>
    </div>

    <!-- Import Progress -->
    <div v-if="importProgress" class="import-progress-bar">
      <el-progress
        :percentage="importProgress.total > 0 ? Math.round((importProgress.current / importProgress.total) * 100) : 0"
        :status="importProgress.total > 0 && importProgress.current >= importProgress.total ? 'success' : undefined"
        :text-inside="true"
        :stroke-width="22"
      />
      <div class="import-progress-detail">
        {{ $t('conversationList.importingDetail', { current: importProgress.current, total: importProgress.total, title: importProgress.title }) }}
      </div>
      <el-button size="small" type="danger" :disabled="stopping" @click="handleCancelImport">
        {{ stopping ? $t('conversationList.importStopping') : $t('conversationList.stopImport') }}
      </el-button>
    </div>

    <!-- Action Bar (always visible) -->
    <div class="batch-bar">
      <template v-if="store.filterStatus === 'deleted'">
        <el-button size="small" @click="handleSelectAll">{{ $t('conversationList.selectAll') }}</el-button>
        <el-button size="small" @click="handleClearSelection">{{ $t('conversationList.cancel') }}</el-button>
        <el-button size="small" type="warning" @click="handlePurgeAll">{{ $t('conversationList.emptyTrash') }}</el-button>
        <el-divider direction="vertical" />
        <el-button size="small" type="danger" :disabled="store.selectedIds.length === 0" @click="handleBatchDelete">{{ $t('conversationList.delete') }}</el-button>
        <el-button size="small" type="success" :disabled="store.selectedIds.length === 0" @click="handleRestore">{{ $t('conversationList.restore') }}</el-button>
        <template v-if="store.selectedIds.length > 0">
          <el-divider direction="vertical" />
          <span class="selected-hint">{{ $t('conversationList.selected', { count: store.selectedIds.length }) }}</span>
        </template>
      </template>

      <template v-else-if="store.filterStatus === 'archived'">
        <el-button size="small" @click="handleSelectAll">{{ $t('conversationList.selectAll') }}</el-button>
        <el-button size="small" @click="handleClearSelection">{{ $t('conversationList.cancel') }}</el-button>
        <el-divider direction="vertical" />
        <el-button size="small" type="danger" :disabled="store.selectedIds.length === 0" @click="handleBatchDelete">{{ $t('conversationList.delete') }}</el-button>
        <el-button size="small" type="success" :disabled="store.selectedIds.length === 0" @click="handleRestore">{{ $t('conversationList.restore') }}</el-button>
        <template v-if="store.selectedIds.length > 0">
          <el-divider direction="vertical" />
          <span class="selected-hint">{{ $t('conversationList.selected', { count: store.selectedIds.length }) }}</span>
        </template>
      </template>

      <template v-else>
        <el-button size="small" @click="handleSelectAll">{{ $t('conversationList.selectAll') }}</el-button>
        <el-button size="small" @click="handleClearSelection">{{ $t('conversationList.cancel') }}</el-button>
        <el-divider direction="vertical" />
        <el-button size="small" type="danger" :disabled="store.selectedIds.length === 0" @click="handleBatchDelete">{{ $t('conversationList.delete') }}</el-button>
        <el-button size="small" :disabled="store.selectedIds.length === 0" @click="handleBatchArchive">{{ $t('conversationList.archive') }}</el-button>
        <el-button size="small" :disabled="store.selectedIds.length === 0" @click="showTagDialog = true">{{ $t('conversationList.addTag') }}</el-button>
        <el-button size="small" :disabled="store.selectedIds.length === 0" @click="handleBatchExport">{{ $t('conversationList.batchExport') }}</el-button>
        <el-button size="small" :disabled="store.selectedIds.length === 0" @click="handleAiClassify" :loading="classifying">{{ $t('conversationList.aiClassify') }}</el-button>
        <el-button size="small" :disabled="store.selectedIds.length === 0" @click="handleExtractKnowledge" :loading="extracting">{{ $t('conversationList.extractNotes') }}</el-button>
        <el-button size="small" data-testid="generate-note-batch" :disabled="store.selectedIds.length === 0 || notes.generatingAny" @click="openGenerateNoteDialog">{{ $t('conversationList.generateNote') }}</el-button>
        <template v-if="store.selectedIds.length > 0">
          <el-divider direction="vertical" />
          <span class="selected-hint">{{ $t('conversationList.selected', { count: store.selectedIds.length }) }}</span>
        </template>
      </template>
    </div>

    <!-- Table -->
    <el-table
      ref="tableRef"
      :data="store.items"
      v-loading="store.loading"
      @selection-change="handleSelectionChange"
      style="width: 100%"
      stripe
    >
      <el-table-column type="selection" width="40" />
      <el-table-column :label="$t('conversationList.title')" min-width="300">
        <template #default="{ row }">
          <router-link :to="`/manage/detail/${row.id}`" class="conv-title">
            {{ row.title || $t('conversation.untitled') }}
          </router-link>
          <!-- §12.5 row states: generating > error > outdated > created. -->
          <el-tag
            v-if="notes.generatingMap[row.id]"
            size="small"
            type="info"
            effect="plain"
            data-testid="note-state-generating"
            class="note-doc-badge"
          >
            <el-icon class="is-loading note-doc-badge-icon"><Loading /></el-icon>
            {{ $t('conversationList.noteStateGenerating') }}
          </el-tag>
          <el-tag
            v-else-if="notes.errorMap[row.id]"
            size="small"
            type="danger"
            effect="dark"
            data-testid="note-state-error"
            class="note-doc-badge note-state-retry"
            :title="notes.errorMap[row.id]"
            @click.stop="retryNoteGeneration(row)"
          >
            {{ $t('conversationList.noteStateError') }}
          </el-tag>
          <el-tag
            v-else-if="notes.outdatedMap[row.id]"
            size="small"
            type="warning"
            effect="dark"
            data-testid="note-state-outdated"
            class="note-doc-badge"
            :title="$t('knowledgeNotes.state.outdated')"
          >
            {{ $t('conversationList.noteStateOutdated') }}
          </el-tag>
          <el-tag
            v-else-if="noteDocCounts[row.id]"
            size="small"
            type="success"
            effect="dark"
            data-testid="note-doc-badge"
            class="note-doc-badge"
            :title="$t('conversationList.noteGeneratedTip', { count: noteDocCounts[row.id] })"
          >
            <el-icon class="note-doc-badge-icon"><Document /></el-icon>
            {{ $t('conversationList.noteBadge', { count: noteDocCounts[row.id] }) }}
          </el-tag>
          <div v-if="row.matchSnippet" class="match-snippet" v-html="row.matchSnippet" />
        </template>
      </el-table-column>
      <el-table-column :label="$t('conversationList.tagColumn')" width="200">
        <template #default="{ row }">
          <el-tag
            v-for="tag in (row.tags || [])"
            :key="tag.id"
            :color="tag.color"
            size="small"
            effect="light"
            style="margin-right: 4px"
          >
            {{ tag.name }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column :label="$t('conversationList.platformColumn')" width="80" align="center">
        <template #default="{ row }">
          <el-tag size="small" type="info">{{ vendorLabel(row.vendor) }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column :label="$t('conversationList.groupColumn')" width="140" align="center">
        <template #default="{ row }">
          <el-tag v-if="row.group_name" size="small" type="warning">{{ row.group_name }}</el-tag>
          <span v-else>-</span>
        </template>
      </el-table-column>
      <el-table-column :label="$t('conversationList.messageCount')" prop="message_count" width="80" align="center" />
      <el-table-column :label="$t('conversationList.time')" width="160">
        <template #default="{ row }">
          {{ formatDate(row.created_at) }}
        </template>
      </el-table-column>
      <el-table-column :label="$t('conversationList.statusColumn')" width="80" align="center">
        <template #default="{ row }">
          <el-tag :type="statusType(row.status)" size="small">{{ statusLabel(row.status) }}</el-tag>
        </template>
      </el-table-column>
      <el-table-column :label="$t('conversationList.actions')" width="140" align="center" fixed="right">
        <template #default="{ row }">
          <el-button
            v-if="row.status !== 'deleted'"
            size="small"
            type="danger"
            link
            @click.stop="handleSingleDelete(row)"
          >
            {{ $t('conversationList.delete') }}
          </el-button>
          <template v-else>
            <el-popconfirm :title="$t('conversationList.confirmPurgeMsg')" @confirm="handleSinglePurge(row)">
              <template #reference>
                <el-button size="small" type="danger" link>
                  {{ $t('conversationList.permanentDelete') }}
                </el-button>
              </template>
            </el-popconfirm>
            <el-button
              size="small"
              type="success"
              link
              @click.stop="handleSingleRestore(row)"
            >
              {{ $t('conversationList.restore') }}
            </el-button>
          </template>
        </template>
      </el-table-column>
    </el-table>

    <!-- Pagination -->
    <div class="pagination">
      <el-pagination
        v-model:current-page="store.currentPage"
        v-model:page-size="store.pageSize"
        :total="store.total"
        :page-sizes="[20, 50, 100]"
        layout="total, sizes, prev, pager, next"
        @current-change="store.fetchList()"
        @size-change="store.fetchList()"
      />
    </div>

    <!-- Tag Assignment Dialog -->
    <el-dialog v-model="showTagDialog" :title="$t('conversationList.batchTagTitle')" width="400">
      <el-checkbox-group v-model="selectedTagIds">
        <el-checkbox v-for="tag in tagStore.tags" :key="tag.id" :label="tag.id">
          {{ tag.name }}
        </el-checkbox>
      </el-checkbox-group>
      <template #footer>
        <el-button @click="showTagDialog = false">{{ $t('common.cancel') }}</el-button>
        <el-button type="primary" @click="applyTags">{{ $t('conversationList.applyBtn') }}</el-button>
      </template>
    </el-dialog>

    <!-- Delete Confirmation Dialog -->
    <el-dialog v-model="showDeleteDialog" :title="$t('conversationList.confirmDelete')" width="400">
      <p v-if="store.filterStatus === 'deleted'">{{ $t('conversationList.confirmPurgeMsg') }}</p>
      <template v-else>
        <p>{{ $t('conversationList.confirmDeleteMsg', { count: store.selectedIds.length }) }}</p>
        <el-checkbox v-model="syncDeleteVendor">{{ $t('conversationList.syncDeleteVendor') }}</el-checkbox>
      </template>
      <template #footer>
        <el-button @click="showDeleteDialog = false">{{ $t('common.cancel') }}</el-button>
        <el-button type="danger" @click="confirmDelete">{{ $t('conversationList.confirmBtn') }}</el-button>
      </template>
    </el-dialog>

    <!-- Generate Knowledge Note Dialog -->
    <GenerateNoteDialog
      v-model="showGenerateNoteDialog"
      :conversation-ids="noteConversationIds"
      :source-message-count="selectedMessageCount"
      @generated="refreshNoteDocCounts"
    />
  </div>
</template>

<script lang="ts">
import * as L from "../../../shared/logger";
import { groupCaptureWarning } from '../../../shared/group-capture'
import { ref } from 'vue'

// Module-level state: survives tab navigation but resets on app restart
const importing = ref(false)
const stopping = ref(false)
const importProgress = ref<{ current: number; total: number; title: string } | null>(null)
const importMode = ref<'full' | 'titles' | 'messages'>('full')
</script>

<script setup lang="ts">
import { computed, onMounted, onUnmounted, watch } from 'vue'
import { useRoute, useRouter } from 'vue-router'
import { Document, Loading, Search } from '@element-plus/icons-vue'
import { ElMessage, ElMessageBox } from 'element-plus'
import { useConversationStore } from '@/stores/conversations'
import { useTagStore } from '@/stores/tags'
import { useNotesStore } from '@/stores/notes'
import { useI18n } from 'vue-i18n'
import GenerateNoteDialog from '@/components/GenerateNoteDialog.vue'

const store = useConversationStore()
const tagStore = useTagStore()
const notes = useNotesStore()
const route = useRoute()
const router = useRouter()
const { t } = useI18n()

const tableRef = ref<any>(null)
const searchKeyword = ref('')
const dateRange = ref<string[]>([])
const showTagDialog = ref(false)
const showDeleteDialog = ref(false)
const selectedTagIds = ref<number[]>([])
const syncDeleteVendor = ref(false)
const classifying = ref(false)
const extracting = ref(false)
const showGenerateNoteDialog = ref(false)
const noteConversationIds = ref<string[]>([])

// Design Phase 1/§7 has-doc-map + §12.5 row states — both come from the notes store.
const noteDocCounts = computed(() => notes.hasDocMap)

function refreshNoteDocCounts() {
  const ids = (store.items || []).map((c: { id: string }) => c.id)
  return notes.refreshDocMap(ids)
}

// §12.5 生成失败·重试 — reopen the generate dialog for that single conversation.
function retryNoteGeneration(row: { id: string }) {
  noteConversationIds.value = [row.id]
  showGenerateNoteDialog.value = true
}

function openGenerateNoteDialog() {
  noteConversationIds.value = [...store.selectedIds]
  showGenerateNoteDialog.value = true
}

// §12.2 体量提示: total messages behind the current selection.
const selectedMessageCount = computed(() =>
  store.items
    .filter((row: { id: string; message_count?: number }) => store.selectedIds.includes(row.id))
    .reduce((sum: number, row: { message_count?: number }) => sum + (Number(row.message_count) || 0), 0)
)
const vendorList = ref<{ name: string; displayName: string }[]>([])

let searchTimer: ReturnType<typeof setTimeout> | null = null

function handleSearch() {
  if (searchTimer) clearTimeout(searchTimer)
  searchTimer = setTimeout(() => {
    if (searchKeyword.value.trim()) {
      store.search(searchKeyword.value.trim())
    } else {
      store.filterKeyword = ''
      store.fetchList()
    }
  }, 300)
}

function handleFilter() {
  // Navigate via router when switching to archived/deleted so sidebar syncs
  if (store.filterStatus === 'archived' || store.filterStatus === 'deleted') {
    router.push({ path: '/manage', query: { status: store.filterStatus } })
    return
  }
  // If was on archived/deleted and now cleared, go back to /manage
  if (route.query.status && !store.filterStatus) {
    router.push('/manage')
    return
  }
  if (dateRange.value && dateRange.value.length === 2) {
    store.filterDateFrom = dateRange.value[0]
    store.filterDateTo = dateRange.value[1]
  } else {
    store.filterDateFrom = ''
    store.filterDateTo = ''
  }
  store.currentPage = 1
  store.fetchList()
  // Any filter change (incl. the status select) can shift the group counts.
  store.fetchGroups(store.filterVendor || undefined)
}

function handleSelectAll() {
  store.selectAll()
  if (tableRef.value) {
    store.items.forEach((row: any) => tableRef.value.toggleRowSelection(row, true))
  }
}

function handleClearSelection() {
  store.clearSelection()
  if (tableRef.value) {
    tableRef.value.clearSelection()
  }
}

function handleSelectionChange(rows: any[]) {
  store.selectedIds = rows.map((r) => r.id)
}

function handleBatchDelete() {
  showDeleteDialog.value = true
}

async function handleSingleDelete(row: any) {
  L.clog("renderer", '[ui] handleSingleDelete called, id:', row.id, 'doubao_id:', row.doubao_id, 'title:', row.title)

  // Local delete first (fast, reliable)
  const result = await store.batchDelete([row.id])
  L.clog("renderer", '[ui] batchDelete result:', JSON.stringify(result))
  if (result.success) {
    ElMessage.success(t('conversationList.deleted') + ': ' + row.title)
  } else {
    ElMessage.error(t('conversationList.deleteFailed') + ': ' + (result.error?.message || ''))
    return
  }

  // Then try to sync-delete from the vendor platform (best-effort)
  if (row.vendor_id && row.vendor) {
    try {
      const syncResult = await window.api.vendor.syncDelete(row.vendor, [row.vendor_id])
      L.clog("renderer", '[ui] vendor syncDelete result:', JSON.stringify(syncResult))
      if (syncResult?.data?.failedIds?.length > 0) {
        L.clogWarn("renderer", '[ui] vendor sync-delete failed for some ids:', syncResult.data.failedIds)
      }
    } catch (err: any) {
      L.clogError("renderer", '[ui] vendor sync-delete error:', err)
    }
  }
}

async function handleSingleRestore(row: any) {
  const result = await store.restore([row.id])
  if (result.success) {
    ElMessage.success(t('conversationList.restored') + ': ' + row.title)
  } else {
    ElMessage.error(t('conversationList.restoreFailed'))
  }
}

async function handleSinglePurge(row: any) {
  const result = await store.purge([row.id])
  if (result.success) {
    ElMessage.success(t('conversationList.purged') + ': ' + row.title)
  } else {
    ElMessage.error(t('conversationList.purgeFailed'))
  }
}

async function handlePurgeAll() {
  try {
    await ElMessageBox.confirm(
      t('conversationList.confirmEmptyTrash'),
      t('conversationList.emptyTrash'),
      { type: 'warning', confirmButtonText: t('conversationList.confirmBtn'), cancelButtonText: t('conversationList.cancelBtn') }
    )
  } catch {
    return
  }
  const result = await store.purgeAll()
  if (result.success) {
    ElMessage.success(t('conversationList.emptiedCount', { count: result.data.purgedCount }))
  } else {
    ElMessage.error(t('conversationList.purgeFailed'))
  }
}

async function confirmDelete() {
  showDeleteDialog.value = false

  const selectedIdsCopy = [...store.selectedIds]

  // If in trash view, permanently delete (purge)
  if (store.filterStatus === 'deleted') {
    const result = await store.purge(selectedIdsCopy)
    if (result.success) {
      ElMessage.success(t('conversationList.purgedCount', { count: result.data.purgedCount }))
    }
    return
  }

  // Collect vendor IDs BEFORE deleting locally (batchDelete refreshes store.items)
  // Group by vendor for sync-delete
  const vendorGroups = new Map<string, string[]>()
  for (const item of store.items) {
    if (selectedIdsCopy.includes(item.id) && item.vendor_id && item.vendor) {
      const ids = vendorGroups.get(item.vendor) || []
      ids.push(item.vendor_id)
      vendorGroups.set(item.vendor, ids)
    }
  }

  // Local delete first (fast, reliable)
  const result = await store.batchDelete(selectedIdsCopy)
  if (result.success) {
    ElMessage.success(t('conversationList.deletedCount', { count: result.data.deletedCount }))
  } else {
    // TODO-045: keep the failed selection so the user can retry after the
    // license is restored; the gate reason must reach the user, not just a log.
    const code = result.error?.code ? `[${result.error.code}] ` : ''
    ElMessage.error(t('conversationList.deleteFailed') + ': ' + code + (result.error?.message || t('common.unknown')))
    return
  }

  // Then try to sync-delete from each vendor platform (best-effort)
  if (syncDeleteVendor.value) {
    for (const [vendor, vendorIds] of vendorGroups) {
      try {
        await window.api.vendor.syncDelete(vendor, vendorIds)
      } catch (err: any) {
        L.clogError("renderer", `[ui] vendor sync-delete error for ${vendor}:`, err)
      }
    }
  }
}

async function handleBatchArchive() {
  const ids = [...store.selectedIds]
  const result = await store.batchArchive(ids)
  if (result.success) {
    ElMessage.success(t('conversationList.archivedCount', { count: result.data.archivedCount }))
  }
}

async function handleRestore() {
  const result = await store.restore(store.selectedIds)
  if (result.success) {
    ElMessage.success(t('conversationList.restoredCount', { count: result.data.restoredCount }))
  }
}

async function applyTags() {
  if (selectedTagIds.value.length === 0) return
  await tagStore.batchAssign(store.selectedIds, selectedTagIds.value)
  showTagDialog.value = false
  selectedTagIds.value = []
  store.fetchList()
  ElMessage.success(t('conversationList.tagsApplied'))
}

async function handleBatchExport() {
  try {
    const result = await window.api.export.batchMarkdown(store.selectedIds)
    if (result.success && result.data.filePaths.length > 0) {
      ElMessage.success(t('conversationList.exported', { count: result.data.filePaths.length, path: result.data.filePaths[0].replace(/[^/\\]+$/, '') }))
    } else if (result.success) {
      ElMessage.info(t('conversationList.noExport'))
    } else {
      ElMessage.error(t('conversationList.exportFailed') + ': ' + (result.error?.message || ''))
    }
  } catch (err: any) {
    ElMessage.error(t('conversationList.exportFailed') + ': ' + err.message)
  }
}

async function handleAiClassify() {
  classifying.value = true
  try {
    const result = await window.api.ai.classify(store.selectedIds)
    if (result.success) {
      ElMessage.success(t('conversationList.classifyDone'))
      store.fetchList()
    } else {
      ElMessage.warning(result.error?.message || t('conversationList.classifyFailed'))
    }
  } finally {
    classifying.value = false
  }
}

async function handleExtractKnowledge() {
  extracting.value = true
  try {
    const result = await window.api.ai.extractKnowledge(store.selectedIds)
    if (result.success) {
      ElMessage.success(t('conversationList.knowledgeGenerated') + ': ' + result.data.title)
    } else {
      ElMessage.warning(result.error?.message || t('conversationList.extractFailed'))
    }
  } finally {
    extracting.value = false
  }
}

async function handleCancelImport() {
  stopping.value = true
  try {
    await window.api.capture.cancelImport()
  } catch {
    // ignore — import handler will finish and surface the result
  }
  // NOTE: keep `stopping` true until handleImportAll finishes, so the
  // "正在停止..." label stays visible while the import winds down.
}

async function handleImportAll() {
  importing.value = true
  importProgress.value = null
  const vendorName = store.filterVendor || 'doubao'
  const mode = importMode.value
  try {
    // For doubao, use the doubao-specific handler (has proper numeric ID filtering)
    // For other vendors, use the vendor-agnostic handler
    const result = vendorName === 'doubao'
      ? await window.api.capture.importAll(mode)
      : await window.api.capture.importAllVendor(vendorName, mode)
    if (result.success) {
      const { imported, skipped, errors, cancelled } = result.data
      if (cancelled) {
        ElMessage.warning(t('conversationList.importCancelled', { count: imported }))
      } else if (mode === 'titles') {
        ElMessage.success(t('conversationList.importTitlesDone', { count: imported }))
      } else if (skipped > 0 && imported === 0) {
        ElMessage.info(t('conversationList.importDoneWithSkipped', { imported, skipped }))
      } else if (skipped > 0) {
        ElMessage.success(t('conversationList.importDoneWithSkipped', { imported, skipped }))
      } else {
        ElMessage.success(t('conversationList.importDone', { count: imported }))
      }
      if (errors > 0 && !cancelled) {
        ElMessage.warning(t('conversationList.importErrors', { count: errors }))
      }
      // TODO-037/TODO-038: keep the import-count message above unchanged; warn
      // when the best-effort group capture could not read project groups —
      // unavailable (nothing read, reason-specific text) or partial (the
      // importer counted captured vs expected API conversations).
      const groupCapture = result.data.groupCapture
      const warning = groupCaptureWarning(groupCapture)
      if (warning.kind === 'partial') {
        ElMessage.warning(
          t('conversationList.groupCapturePartial', {
            captured: groupCapture.captured,
            expected: groupCapture.expected,
            missing: groupCapture.missing
          })
        )
      } else if (warning.kind === 'unavailable') {
        const reasonKey: Record<string, string> = {
          VIEW_NOT_READY: 'groupCaptureViewNotReady',
          NO_PROJECT_SECTION: 'groupCaptureNoProjectSection',
          DOM_NOT_READY: 'groupCaptureDomNotReady',
          NO_CHAT_LINKS: 'groupCaptureNoChatLinks',
          TIMEOUT: 'groupCaptureTimeout',
          CANCELLED: 'groupCaptureCancelled'
        }
        const key = reasonKey[warning.reason || ''] || 'groupCaptureNoChatLinks'
        ElMessage.warning(
          t('conversationList.groupCaptureUnavailable', {
            reason: t(`conversationList.${key}`)
          })
        )
      }
      store.fetchList()
      // A fresh import may introduce new platform groups — refresh the dropdown.
      store.fetchGroups(store.filterVendor || undefined)
    } else {
      ElMessage.warning(result.error?.message || t('conversationList.importFailed'))
    }
  } catch (err: any) {
    ElMessage.error(t('conversationList.importError') + ': ' + err.message)
  } finally {
    importing.value = false
    stopping.value = false
    importProgress.value = null
  }
}

function formatDate(dateStr: string): string {
  if (!dateStr) return ''
  return dateStr.replace('T', ' ').slice(0, 16)
}

function statusLabel(status: string): string {
  return t(`status.${status}`) || status
}

function vendorLabel(vendor: string): string {
  const found = vendorList.value.find(v => v.name === vendor)
  return found ? found.displayName : vendor || 'Doubao'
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

// Handle route query for status filter (sidebar archive / trash)
watch(
  () => route.query.status,
  (val) => {
    if (val) {
      store.filterStatus = val as string
    } else {
      store.filterStatus = 'active'
    }
    // 归档/回收站 hide the toolbar (incl. the group select), so a group picked
    // on the active list would narrow those views invisibly — drop it there.
    if (val === 'deleted' || val === 'archived') store.filterGroup = ''
    store.fetchList()
    // The counts in the group dropdown are scoped to this status.
    store.fetchGroups(store.filterVendor || undefined)
  },
  { immediate: true }
)

// Handle route query for vendor filter (default to active vendor from App.vue)
watch(
  () => route.query.vendor,
  (val) => {
    if (val) {
      store.filterVendor = val as string
      store.fetchList()
    }
  },
  { immediate: true }
)

// The group dropdown follows the active platform, and a group selected for
// another platform must not silently filter the new platform's list to zero.
watch(
  () => store.filterVendor,
  () => {
    if (store.filterGroup) {
      store.filterGroup = ''
      store.currentPage = 1
      store.fetchList()
    }
    store.fetchGroups(store.filterVendor || undefined)
  }
)

// Handle route param for tag filtering (sidebar tag tree)
watch(
  () => route.params.tagId,
  (val) => {
    if (val) {
      store.filterTagIds = [Number(val)]
    } else {
      store.filterTagIds = []
    }
    store.currentPage = 1
    store.fetchList()
  },
  { immediate: true }
)

let cleanupProgressListener: (() => void) | null = null

// The badge tracks whichever rows are on screen — refresh whenever the list
// page is replaced (fetchList swaps the items array reference).
watch(
  () => store.items,
  () => refreshNoteDocCounts(),
  { immediate: true }
)

onMounted(async () => {
  tagStore.fetchTags()
  store.fetchGroups(store.filterVendor || undefined)
  cleanupProgressListener = window.api.capture.onImportProgress((data: any) => {
    // Electron does not guarantee capture:import-progress (webContents.send)
    // is delivered before the capture:import-* invoke reply. A progress event
    // arriving after the import completed would re-show the "正在导入" alert, so
    // only apply progress while an import is actually running.
    if (importing.value) {
      importProgress.value = data
    }
  })
  // Load vendor list for platform filter
  try {
    const result = await window.api.vendor.list()
    if (result.success) vendorList.value = result.data
  } catch {
    // fallback
    vendorList.value = [{ name: 'doubao', displayName: 'Doubao' }]
  }
})

onUnmounted(() => {
  if (cleanupProgressListener) {
    cleanupProgressListener()
    cleanupProgressListener = null
  }
})
</script>

<style scoped>
.conversation-list {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.toolbar {
  display: flex;
  gap: 8px;
  flex-wrap: wrap;
  align-items: center;
}

.toolbar .spacer {
  flex: 1;
}

.batch-bar {
  display: flex;
  align-items: center;
  gap: 8px;
  padding: 8px 12px;
  background: #ecf5ff;
  border-radius: 6px;
  font-size: 13px;
}

.selected-hint {
  color: #409eff;
  font-weight: 500;
}

.conv-title {
  color: #303133;
  text-decoration: none;
  font-weight: 500;
}

.conv-title:hover {
  color: #409eff;
}

.note-doc-badge {
  margin-left: 8px;
}

.note-doc-badge-icon {
  margin-right: 2px;
  vertical-align: -2px;
}

.note-state-retry {
  cursor: pointer;
}

.match-snippet {
  font-size: 12px;
  color: #909399;
  margin-top: 4px;
}

.match-snippet :deep(mark) {
  background: #ffd666;
  padding: 0 2px;
  border-radius: 2px;
}

.pagination {
  display: flex;
  justify-content: flex-end;
  margin-top: 8px;
}

.import-progress-bar {
  padding: 12px;
  background: #f0f9ff;
  border-radius: 8px;
  border: 1px solid #e1f0ff;
}

.import-progress-detail {
  margin-top: 8px;
  font-size: 13px;
  color: #606266;
  text-align: center;
  overflow: hidden;
  text-overflow: ellipsis;
  white-space: nowrap;
}
</style>
