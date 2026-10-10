<template>
  <div class="topic-clusters">
    <div class="header">
      <h3>{{ $t('topics.title') }}</h3>
      <el-button type="primary" @click="runClustering" :loading="loading">
        {{ clusters.length ? $t('topics.reCluster') : $t('topics.startCluster') }}
      </el-button>
    </div>

    <el-empty v-if="!loading && clusters.length === 0" :description="$t('topics.empty')" />

    <div v-else class="cluster-list">
      <el-collapse v-model="expandedTopics">
        <el-collapse-item
          v-for="(cluster, idx) in clusters"
          :key="idx"
          :name="idx"
        >
          <template #title>
            <div class="cluster-title">
              <el-tag type="primary" effect="plain">{{ cluster.topic }}</el-tag>
              <span class="cluster-count">{{ $t('topics.conversations', { count: cluster.conversations.length }) }}</span>
            </div>
          </template>
          <div class="cluster-conversations">
            <div
              v-for="conv in cluster.conversations"
              :key="conv.id"
              class="conv-item"
              @click="$router.push(`/manage/detail/${conv.id}`)"
            >
              <span class="conv-title">{{ conv.title || $t('conversation.untitled') }}</span>
              <span class="conv-date">{{ formatDate(conv.created_at) }}</span>
            </div>
          </div>
        </el-collapse-item>
      </el-collapse>
    </div>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted } from 'vue'
import { useI18n } from 'vue-i18n'
import { ElMessage } from 'element-plus'

interface ClusterConversation {
  id: string
  title: string
  created_at: string
}

interface TopicCluster {
  topic: string
  conversations: ClusterConversation[]
}

const { t } = useI18n()
const loading = ref(false)
const clusters = ref<TopicCluster[]>([])
const expandedTopics = ref<number[]>([])

async function runClustering() {
  loading.value = true
  try {
    const result = await window.api.ai.cluster()
    if (result.success && result.data.clusters) {
      // Enrich cluster data with conversation titles
      const enriched: TopicCluster[] = []
      for (const cluster of result.data.clusters) {
        const convs: ClusterConversation[] = []
        for (const id of cluster.conversationIds) {
          try {
            const convResult = await window.api.conversations.get(id)
            if (convResult.success) {
              convs.push({
                id,
                title: convResult.data.title,
                created_at: convResult.data.created_at
              })
            }
          } catch {
            convs.push({ id, title: id, created_at: '' })
          }
        }
        enriched.push({ topic: cluster.topic, conversations: convs })
      }
      clusters.value = enriched
      expandedTopics.value = enriched.map((_, i) => i)
      await saveClusters()
      ElMessage.success(t('topics.clustered', { count: enriched.length }))
    } else {
      ElMessage.warning(result.error?.message || t('topics.clusterFailed'))
    }
  } finally {
    loading.value = false
  }
}

function formatDate(dateStr: string): string {
  if (!dateStr) return ''
  return dateStr.replace('T', ' ').slice(0, 16)
}

async function saveClusters() {
  try {
    await window.api.settings.set('topic_clusters_data', JSON.stringify(clusters.value))
  } catch { /* ignore */ }
}

async function loadSavedClusters() {
  try {
    const result = await window.api.settings.get('topic_clusters_data')
    if (result.success && result.data) {
      const saved = JSON.parse(result.data)
      if (Array.isArray(saved) && saved.length > 0) {
        clusters.value = saved
        expandedTopics.value = saved.map((_: any, i: number) => i)
      }
    }
  } catch { /* ignore */ }
}

onMounted(loadSavedClusters)
</script>

<style scoped>
.topic-clusters {
  display: flex;
  flex-direction: column;
  gap: 16px;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.cluster-title {
  display: flex;
  align-items: center;
  gap: 8px;
}

.cluster-count {
  font-size: 12px;
  color: #909399;
}

.conv-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  cursor: pointer;
  border-radius: 4px;
  transition: background 0.2s;
}

.conv-item:hover {
  background: #f5f7fa;
}

.conv-title {
  font-size: 14px;
  color: #303133;
}

.conv-date {
  font-size: 12px;
  color: #c0c4cc;
}
</style>
