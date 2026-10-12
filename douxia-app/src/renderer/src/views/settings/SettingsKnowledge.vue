<template>
  <el-card shadow="never" class="settings-section">
    <template #header>{{ $t('settings.knowledgeNote') }}</template>
    <el-form label-width="120px">
      <el-form-item :label="$t('settings.knowledgeNoteFolder')">
        <div class="db-path-row">
          <el-input
            v-model="settingsStore.noteLocalFolder"
            readonly
            :placeholder="$t('settings.knowledgeNoteFolderPlaceholder')"
            style="max-width: 400px"
          />
          <el-button @click="changeNoteFolder">{{ $t('settings.selectDir') }}</el-button>
          <el-button
            v-if="settingsStore.noteLocalFolder"
            type="danger"
            plain
            @click="clearNoteFolder"
          >{{ $t('settings.clearDir') }}</el-button>
        </div>
        <div class="tip">{{ $t('settings.knowledgeNoteFolderTip') }}</div>
      </el-form-item>
      <el-form-item :label="$t('settings.knowledgeNoteRepoUrl')">
        <el-input
          v-model="settingsStore.noteRepoUrl"
          :placeholder="$t('settings.knowledgeNoteRepoUrlPlaceholder')"
          style="max-width: 400px"
        />
      </el-form-item>
      <el-form-item :label="$t('settings.knowledgeNoteFormat')">
        <el-select v-model="settingsStore.noteDefaultFormat" style="max-width: 200px">
          <el-option v-for="f in noteFormatOptions" :key="f.value" :label="f.label" :value="f.value" />
        </el-select>
        <span class="tip">{{ $t('settings.knowledgeNoteFormatTip') }}（{{ $t('knowledgeNotes.dialog.formatTip') }}）</span>
      </el-form-item>
      <el-form-item :label="$t('settings.knowledgeNoteAutoPush')">
        <el-switch v-model="settingsStore.noteGitAutoPush" />
        <span class="tip">{{ $t('settings.knowledgeNoteAutoPushTip') }}</span>
      </el-form-item>
      <el-form-item :label="$t('settings.knowledgeNoteSubdir')">
        <el-switch v-model="settingsStore.noteSubdirByTopic" />
        <span class="tip">{{ $t('settings.knowledgeNoteSubdirTip') }}</span>
      </el-form-item>
      <el-form-item>
        <el-button type="primary" @click="saveKnowledgeNoteSettings">{{ $t('settings.save') }}</el-button>
      </el-form-item>
    </el-form>
  </el-card>

  <!-- TODO-007: refresh the embedded create-knowledge-doc skill from a local folder -->
  <el-card shadow="never" class="settings-section">
    <template #header>{{ $t('settings.skillSyncTitle') }}</template>
    <el-form label-width="120px">
      <el-form-item :label="$t('settings.skillSource')">
        <div class="db-path-row">
          <el-input
            v-model="skillSource"
            readonly
            data-testid="skill-source-input"
            :placeholder="skillSourceDefault || $t('settings.skillSourcePlaceholder')"
            style="max-width: 400px"
          />
          <el-button @click="changeSkillSource">{{ $t('settings.selectDir') }}</el-button>
          <el-button v-if="skillSource" data-testid="skill-source-reset" @click="resetSkillSource">{{
            $t('settings.restoreDefault')
          }}</el-button>
        </div>
        <div class="tip">{{ $t('settings.skillSourceTip') }}</div>
      </el-form-item>
      <el-form-item>
        <el-button
          type="primary"
          data-testid="skill-sync"
          :loading="syncingSkill"
          @click="syncSkill"
        >{{ $t('settings.syncSkill') }}</el-button>
      </el-form-item>
    </el-form>
  </el-card>
</template>

<script setup lang="ts">
import { ref, computed, onMounted } from 'vue'
import { ElMessage } from 'element-plus'
import { useI18n } from 'vue-i18n'
import { useSettingsStore } from '@/stores/settings'

const settingsStore = useSettingsStore()
const { t } = useI18n()

// TODO-007: create-knowledge-doc skill sync source ("" = use the main-process default).
const skillSource = ref('')
const skillSourceDefault = ref('')
const syncingSkill = ref(false)

const noteFormatOptions = computed(() => [
  { value: 'auto', label: t('knowledgeNotes.formatOptions.auto') },
  { value: 'brief', label: t('knowledgeNotes.formatOptions.brief') },
  { value: 'single', label: t('knowledgeNotes.formatOptions.single') },
  { value: 'folder', label: t('knowledgeNotes.formatOptions.folder') }
])

async function changeNoteFolder() {
  const result = await window.api.notes.pickFolder()
  if (result.success && result.data) {
    settingsStore.noteLocalFolder = result.data
  }
}

function clearNoteFolder() {
  settingsStore.noteLocalFolder = ''
}

async function saveKnowledgeNoteSettings() {
  const result = await settingsStore.saveNoteSettings()
  if (result.success) {
    ElMessage.success(t('settings.knowledgeNoteSaved'))
  } else {
    ElMessage.error(result.error?.message || t('common.failed'))
  }
}

// ─── TODO-007: create-knowledge-doc skill sync ─────────────────────

async function loadSkillSource() {
  const result = await window.api.notes.configGet()
  if (result.success && result.data) {
    skillSourceDefault.value = result.data.skill_source_default || ''
    // Only an explicit override is shown as a value; with none set the input
    // stays empty and its placeholder carries the main-process default, which
    // is also the state 「重置为默认」 returns to.
    skillSource.value = result.data.note_skill_source || ''
  }
}

async function persistSkillSource(value: string) {
  skillSource.value = value
  const result = await window.api.notes.configSet({ note_skill_source: value })
  if (!result.success) {
    ElMessage.error(result.error?.message || t('common.failed'))
  }
}

async function changeSkillSource() {
  const result = await window.api.notes.pickFolder(t('settings.skillSourcePickTitle'))
  if (result.success && result.data) await persistSkillSource(result.data)
}

async function resetSkillSource() {
  // Clear the override instead of freezing today's default path — the
  // main-process default can move (new machine, new checkout), and an empty
  // value means "follow the default" in the input's placeholder too.
  await persistSkillSource('')
}

async function syncSkill() {
  const source = (skillSource.value || skillSourceDefault.value).trim()
  if (!source) {
    ElMessage.error(t('settings.skillSourcePlaceholder'))
    return
  }
  syncingSkill.value = true
  try {
    const result = await window.api.notes.syncSkill(source)
    if (result.success) {
      ElMessage.success(
        t('settings.syncSkillSuccess', {
          copied: result.data.copied.length,
          skipped: result.data.skipped.length
        })
      )
      return
    }
    // The source folder is incomplete — main already listed what is missing
    // and wrote nothing.
    if (result.error?.code === 'SKILL_SOURCE_INCOMPLETE') {
      ElMessage.error(t('settings.syncSkillMissing', { list: result.error.message }))
      return
    }
    ElMessage.error(result.error?.message || t('settings.syncSkillFailed'))
  } catch (err) {
    ElMessage.error(err instanceof Error ? err.message : t('settings.syncSkillFailed'))
  } finally {
    syncingSkill.value = false
  }
}

onMounted(() => {
  loadSkillSource()
})
</script>

<style scoped>
.db-path-row {
  display: flex;
  gap: 8px;
  align-items: center;
}

.tip {
  margin-left: 12px;
  font-size: 12px;
  color: #909399;
}
</style>
