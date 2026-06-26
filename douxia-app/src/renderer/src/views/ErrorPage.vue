<template>
  <div class="error-page">
    <el-result icon="error" :title="$t('error.title')" :sub-title="$t('error.subtitle')">
      <template #extra>
        <div v-if="errorMessage" class="error-detail">
          <el-text type="info" size="small">{{ errorMessage }}</el-text>
        </div>
        <el-button type="primary" @click="goHome">{{ $t('error.goHome') }}</el-button>
        <el-button @click="reload">{{ $t('error.reload') }}</el-button>
      </template>
    </el-result>
  </div>
</template>

<script setup lang="ts">
import { computed } from 'vue'
import { useI18n } from 'vue-i18n'
import { useRoute, useRouter } from 'vue-router'

const route = useRoute()
const router = useRouter()
const { t } = useI18n()

const errorMessage = computed(() => (route.query.message as string) || '')

function goHome() {
  router.push('/')
}

function reload() {
  window.location.reload()
}
</script>

<style scoped>
.error-page {
  display: flex;
  align-items: center;
  justify-content: center;
  height: 100%;
}
.error-detail {
  margin-bottom: 16px;
  max-width: 400px;
  word-break: break-word;
}
</style>
