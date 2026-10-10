<template>
  <div class="knowledge-graph">
    <div class="header">
      <h3>{{ $t('graph.title') }}</h3>
      <el-button type="primary" @click="buildGraph" :loading="loading">
        {{ hasData ? $t('graph.regenerate') : $t('graph.generate') }}
      </el-button>
    </div>

    <el-empty v-if="!loading && !hasData" :description="$t('graph.empty')" />

    <div v-show="hasData" ref="graphContainer" class="graph-container"></div>

    <!-- Node detail panel -->
    <el-drawer v-model="showDetail" :title="selectedNode?.label" direction="rtl" size="320px">
      <template v-if="selectedConversations.length > 0">
        <div class="detail-list">
          <div
            v-for="conv in selectedConversations"
            :key="conv.id"
            class="detail-item"
            @click="$router.push(`/manage/detail/${conv.id}`); showDetail = false"
          >
            <span>{{ conv.title || $t('conversation.untitled') }}</span>
            <span class="detail-date">{{ conv.created_at?.slice(0, 10) }}</span>
          </div>
        </div>
      </template>
    </el-drawer>
  </div>
</template>

<script setup lang="ts">
import { ref, onMounted, onBeforeUnmount } from 'vue'
import { useI18n } from 'vue-i18n'
import { Network } from 'vis-network'
import { DataSet } from 'vis-data'
import { ElMessage } from 'element-plus'

const { t } = useI18n()
const graphContainer = ref<HTMLElement | null>(null)
const loading = ref(false)
const hasData = ref(false)
const showDetail = ref(false)
const selectedNode = ref<{ id: string; label: string } | null>(null)
const selectedConversations = ref<{ id: string; title: string; created_at: string }[]>([])

let network: Network | null = null
let clusterData: { topic: string; conversationIds: string[] }[] = []

async function buildGraph() {
  loading.value = true
  try {
    const result = await window.api.ai.cluster()
    if (!result.success || !result.data.clusters) {
      ElMessage.warning(result.error?.message || t('graph.failed'))
      return
    }

    clusterData = result.data.clusters
    const nodes = new DataSet<any>()
    const edges = new DataSet<any>()

    // Add topic nodes
    const colors = ['#409eff', '#67c23a', '#e6a23c', '#f56c6c', '#909399', '#b37feb', '#36cfc9', '#ff85c0']
    clusterData.forEach((cluster, idx) => {
      nodes.add({
        id: `topic-${idx}`,
        label: cluster.topic,
        shape: 'dot',
        size: 20 + cluster.conversationIds.length * 3,
        color: colors[idx % colors.length],
        font: { size: 14, color: '#303133' }
      })
    })

    // Add edges between topics that share common "themes" (adjacent topics)
    for (let i = 0; i < clusterData.length; i++) {
      for (let j = i + 1; j < clusterData.length; j++) {
        // Connect topics with dashed lines (conceptual relationship)
        if (clusterData[i].conversationIds.length > 0 && clusterData[j].conversationIds.length > 0) {
          edges.add({
            from: `topic-${i}`,
            to: `topic-${j}`,
            dashes: true,
            color: { color: '#e4e7ed', highlight: '#409eff' },
            width: 1
          })
        }
      }
    }

    renderNetwork(nodes, edges)
    hasData.value = true
    await saveGraph()
    ElMessage.success(t('graph.generated', { count: clusterData.length }))
  } finally {
    loading.value = false
  }
}

function renderNetwork(nodes: DataSet<any>, edges: DataSet<any>) {
  if (!graphContainer.value) return
  if (network) network.destroy()

  network = new Network(graphContainer.value, { nodes, edges }, {
    physics: {
      solver: 'forceAtlas2Based',
      forceAtlas2Based: { gravitationalConstant: -50, springLength: 150 }
    },
    interaction: { hover: true, tooltipDelay: 200 },
    nodes: { borderWidth: 2, shadow: true },
    edges: { smooth: { enabled: true, type: 'continuous', roundness: 0.5 } }
  })

  network.on('click', async (params) => {
    if (params.nodes.length > 0) {
      const nodeId = params.nodes[0] as string
      const idx = parseInt(nodeId.replace('topic-', ''))
      const cluster = clusterData[idx]
      if (!cluster) return

      selectedNode.value = { id: nodeId, label: cluster.topic }
      // Load conversation details
      const convs: { id: string; title: string; created_at: string }[] = []
      for (const id of cluster.conversationIds) {
        try {
          const r = await window.api.conversations.get(id)
          if (r.success) {
            convs.push({ id, title: r.data.title, created_at: r.data.created_at })
          }
        } catch {
          convs.push({ id, title: id, created_at: '' })
        }
      }
      selectedConversations.value = convs
      showDetail.value = true
    }
  })
}

onBeforeUnmount(() => {
  if (network) network.destroy()
})

async function saveGraph() {
  try {
    await window.api.settings.set('knowledge_graph_data', JSON.stringify(clusterData))
  } catch { /* ignore */ }
}

async function loadSavedGraph() {
  try {
    const result = await window.api.settings.get('knowledge_graph_data')
    if (result.success && result.data) {
      const saved = JSON.parse(result.data)
      if (Array.isArray(saved) && saved.length > 0) {
        clusterData = saved
        const nodes = new DataSet<any>()
        const edges = new DataSet<any>()
        const colors = ['#409eff', '#67c23a', '#e6a23c', '#f56c6c', '#909399', '#b37feb', '#36cfc9', '#ff85c0']
        clusterData.forEach((cluster, idx) => {
          nodes.add({
            id: `topic-${idx}`,
            label: cluster.topic,
            shape: 'dot',
            size: 20 + cluster.conversationIds.length * 3,
            color: colors[idx % colors.length],
            font: { size: 14, color: '#303133' }
          })
        })
        for (let i = 0; i < clusterData.length; i++) {
          for (let j = i + 1; j < clusterData.length; j++) {
            if (clusterData[i].conversationIds.length > 0 && clusterData[j].conversationIds.length > 0) {
              edges.add({
                from: `topic-${i}`,
                to: `topic-${j}`,
                dashes: true,
                color: { color: '#e4e7ed', highlight: '#409eff' },
                width: 1
              })
            }
          }
        }
        renderNetwork(nodes, edges)
        hasData.value = true
      }
    }
  } catch { /* ignore */ }
}

onMounted(loadSavedGraph)
</script>

<style scoped>
.knowledge-graph {
  display: flex;
  flex-direction: column;
  gap: 16px;
  height: 100%;
}

.header {
  display: flex;
  align-items: center;
  justify-content: space-between;
}

.graph-container {
  flex: 1;
  min-height: 400px;
  border: 1px solid #e4e7ed;
  border-radius: 8px;
  background: #fafafa;
}

.detail-list {
  display: flex;
  flex-direction: column;
  gap: 8px;
}

.detail-item {
  display: flex;
  justify-content: space-between;
  align-items: center;
  padding: 8px 12px;
  border-radius: 4px;
  cursor: pointer;
  font-size: 14px;
}

.detail-item:hover {
  background: #f5f7fa;
}

.detail-date {
  font-size: 12px;
  color: #c0c4cc;
}
</style>
