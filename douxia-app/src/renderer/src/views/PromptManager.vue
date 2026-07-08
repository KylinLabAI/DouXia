<template>
  <div class="prompt-manager">
    <div class="header">
      <h3>{{ $t('prompts.title') }}</h3>
      <p class="desc">{{ $t('prompts.description') }}</p>
    </div>

    <el-table :data="promptStore.prompts" v-loading="promptStore.loading" stripe>
      <el-table-column :label="$t('prompts.name')" prop="name" width="140" />
      <el-table-column :label="$t('prompts.promptPreview')" prop="prompt" min-width="300">
        <template #default="{ row }">
          <div class="prompt-preview">
            {{ (row.prompt || '').slice(0, 100) }}{{ (row.prompt || '').length > 100 ? '...' : '' }}
          </div>
        </template>
      </el-table-column>
      <el-table-column :label="$t('prompts.status')" width="100" align="center">
        <template #default="{ row }">
          <el-tag :type="row.isModified ? 'warning' : 'success'" size="small">
            {{ row.isModified ? $t('prompts.modified') : $t('prompts.default') }}
          </el-tag>
        </template>
      </el-table-column>
      <el-table-column :label="$t('prompts.updatedAt')" width="160">
        <template #default="{ row }">
          {{ row.updated_at ? formatDate(row.updated_at) : '-' }}
        </template>
      </el-table-column>
      <el-table-column :label="$t('prompts.actions')" width="200">
        <template #default="{ row }">
          <el-button size="small" text type="primary" @click="openEdit(row)">
            {{ $t('prompts.edit') }}
          </el-button>
          <el-popconfirm
            v-if="row.isModified"
            :title="$t('prompts.confirmReset')"
            @confirm="handleReset(row.key)"
          >
            <template #reference>
              <el-button size="small" text type="warning">
                {{ $t('prompts.reset') }}
              </el-button>
            </template>
          </el-popconfirm>
        </template>
      </el-table-column>
    </el-table>

    <!-- Edit Dialog -->
    <el-dialog
      v-model="showEditDialog"
      :title="$t('prompts.editTitle', { name: editName })"
      width="720px"
      destroy-on-close
    >
      <div class="edit-dialog-body">
        <p class="edit-desc">{{ editDescription }}</p>
        <el-input
          v-model="editPrompt"
          type="textarea"
          :rows="16"
          :placeholder="$t('prompts.editPlaceholder')"
        />
        <div class="char-count">{{ $t('prompts.chars', { count: editPrompt.length }) }}</div>
      </div>
      <template #footer>
        <el-button @click="showEditDialog = false">{{ $t('common.cancel') }}</el-button>
        <el-popconfirm
          v-if="editKey && promptStore.prompts.find(p => p.key === editKey)?.isModified"
          :title="$t('prompts.confirmReset')"
          @confirm="handleResetFromDialog"
        >
          <template #reference>
            <el-button type="warning">{{ $t('prompts.reset') }}</el-button>
          </template>
        </el-popconfirm>
        <el-button type="primary" @click="handleSave" :disabled="!editPrompt.trim()">
          {{ $t('common.save') }}
        </el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'
import { usePromptStore, PromptTemplate } from '@/stores/prompts'

const promptStore = usePromptStore()
const { t } = useI18n()

const showEditDialog = ref(false)
const editKey = ref('')
const editName = ref('')
const editDescription = ref('')
const editPrompt = ref('')

function openEdit(row: PromptTemplate) {
  editKey.value = row.key
  editName.value = row.name
  editDescription.value = row.description
  editPrompt.value = row.prompt || ''
  showEditDialog.value = true
}

async function handleSave() {
  const result = await promptStore.updatePrompt(editKey.value, editPrompt.value)
  if (result.success) {
    ElMessage.success(t('prompts.saved'))
    showEditDialog.value = false
  } else {
    ElMessage.error(result.error?.message || t('prompts.saveFailed'))
  }
}

async function handleReset(key: string) {
  const result = await promptStore.resetPrompt(key)
  if (result.success) {
    ElMessage.success(t('prompts.resetDone'))
  }
}

async function handleResetFromDialog() {
  await handleReset(editKey.value)
  // Refresh the edit prompt text from store
  const updated = promptStore.prompts.find(p => p.key === editKey.value)
  if (updated) {
    editPrompt.value = updated.prompt || ''
  }
}

function formatDate(dateStr: string): string {
  if (!dateStr) return '-'
  return dateStr.replace('T', ' ').slice(0, 16)
}

onMounted(() => {
  promptStore.fetchPrompts()
})
</script>

<style scoped>
.prompt-manager {
  display: flex;
  flex-direction: column;
  gap: 16px;
  max-width: 960px;
}

.header h3 {
  margin-bottom: 4px;
}

.header .desc {
  color: #909399;
  font-size: 13px;
  margin: 0;
}

.prompt-preview {
  color: #606266;
  font-size: 13px;
  white-space: pre-wrap;
  word-break: break-all;
}

.edit-dialog-body {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.edit-desc {
  color: #909399;
  font-size: 13px;
  margin: 0;
}

.char-count {
  font-size: 12px;
  color: #c0c4cc;
  text-align: right;
}
</style>
