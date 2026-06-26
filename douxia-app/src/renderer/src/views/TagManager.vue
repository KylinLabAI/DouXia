<template>
  <div class="tag-manager">
    <div class="header">
      <h3>{{ $t('tags.title') }}</h3>
      <el-button type="primary" @click="showAddDialog = true">{{ $t('tags.create') }}</el-button>
    </div>

    <el-table :data="tagStore.tags" v-loading="tagStore.loading" stripe>
      <el-table-column :label="$t('tags.color')" width="80">
        <template #default="{ row }">
          <div class="color-dot" :style="{ background: row.color || '#409eff' }" />
        </template>
      </el-table-column>
      <el-table-column :label="$t('tags.name')" prop="name" />
      <el-table-column :label="$t('tags.conversationCount')" prop="conversation_count" width="120" align="center" />
      <el-table-column :label="$t('tags.createdAt')" width="160">
        <template #default="{ row }">
          {{ row.created_at?.replace('T', ' ').slice(0, 16) }}
        </template>
      </el-table-column>
      <el-table-column :label="$t('tags.actions')" width="160">
        <template #default="{ row }">
          <el-button size="small" text @click="openEdit(row)">{{ $t('tags.edit') }}</el-button>
          <el-popconfirm :title="$t('tags.confirmDelete')" @confirm="handleDelete(row.id)">
            <template #reference>
              <el-button size="small" text type="danger">{{ $t('tags.delete') }}</el-button>
            </template>
          </el-popconfirm>
        </template>
      </el-table-column>
    </el-table>

    <!-- Add Tag Dialog -->
    <el-dialog v-model="showAddDialog" :title="$t('tags.addDialog')" width="360">
      <el-form label-width="60px">
        <el-form-item :label="$t('tags.nameLabel')">
          <el-input v-model="newTagName" :placeholder="$t('tags.namePlaceholder')" maxlength="20" />
        </el-form-item>
        <el-form-item :label="$t('tags.colorLabel')">
          <el-color-picker v-model="newTagColor" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showAddDialog = false">{{ $t('common.cancel') }}</el-button>
        <el-button type="primary" @click="handleCreate" :disabled="!newTagName.trim()">{{ $t('tags.createBtn') }}</el-button>
      </template>
    </el-dialog>

    <!-- Edit Tag Dialog -->
    <el-dialog v-model="showEditDialog" :title="$t('tags.editDialog')" width="360">
      <el-form label-width="60px">
        <el-form-item :label="$t('tags.nameLabel')">
          <el-input v-model="editTagName" maxlength="20" />
        </el-form-item>
        <el-form-item :label="$t('tags.colorLabel')">
          <el-color-picker v-model="editTagColor" />
        </el-form-item>
      </el-form>
      <template #footer>
        <el-button @click="showEditDialog = false">{{ $t('common.cancel') }}</el-button>
        <el-button type="primary" @click="handleUpdate">{{ $t('tags.saveBtn') }}</el-button>
      </template>
    </el-dialog>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'
import { useTagStore } from '@/stores/tags'

const tagStore = useTagStore()
const { t } = useI18n()

const showAddDialog = ref(false)
const showEditDialog = ref(false)
const newTagName = ref('')
const newTagColor = ref('#409eff')
const editTagId = ref<number>(0)
const editTagName = ref('')
const editTagColor = ref('')

function openEdit(tag: any) {
  editTagId.value = tag.id
  editTagName.value = tag.name
  editTagColor.value = tag.color || '#409eff'
  showEditDialog.value = true
}

async function handleCreate() {
  const result = await tagStore.createTag(newTagName.value.trim(), newTagColor.value)
  if (result.success) {
    ElMessage.success(t('tags.created'))
    showAddDialog.value = false
    newTagName.value = ''
    newTagColor.value = '#409eff'
  }
}

async function handleUpdate() {
  const result = await tagStore.updateTag(editTagId.value, {
    name: editTagName.value.trim(),
    color: editTagColor.value
  })
  if (result.success) {
    ElMessage.success(t('tags.updated'))
    showEditDialog.value = false
  }
}

async function handleDelete(id: number) {
  await tagStore.deleteTag(id)
  ElMessage.success(t('tags.deleted'))
}

onMounted(() => {
  tagStore.fetchTags()
})
</script>

<style scoped>
.tag-manager {
  display: flex;
  flex-direction: column;
  gap: 12px;
}

.header {
  display: flex;
  justify-content: space-between;
  align-items: center;
}

.color-dot {
  width: 20px;
  height: 20px;
  border-radius: 50%;
  border: 1px solid #dcdfe6;
}
</style>
