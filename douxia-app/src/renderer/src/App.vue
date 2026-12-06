<template>
  <div class="app-container">
    <!-- Top Tab Bar -->
    <div class="tab-bar">
      <div class="app-title"><img :src="appIcon" class="app-icon" alt="" /> {{ $t('app.name') }}</div>
      <div class="tabs">
        <div
          :class="['tab', { active: isVendorTabActive }]"
          @click="goToActiveVendor"
        >
          <el-icon :size="16"><ChatDotRound /></el-icon>
          <span>{{ activeVendorLabel }}</span>
        </div>
        <div
          :class="['tab', { active: route.path.startsWith('/manage') }]"
          @click="goTo('/manage')"
        >
          <el-icon :size="16"><Management /></el-icon>
          <span>{{ $t('nav.knowledgeManagement') }}</span>
        </div>
        <div
          :class="['tab', { active: route.path === '/settings' }]"
          @click="goTo('/settings')"
        >
          <el-icon :size="16"><Setting /></el-icon>
          <span>{{ $t('nav.settings') }}</span>
        </div>
        <div
          :class="['tab', { active: route.path === '/account' }]"
          @click="goTo('/account')"
        >
          <el-icon :size="16"><UserFilled /></el-icon>
          <span>{{ $t('nav.account') }}</span>
        </div>
        <div
          :class="['tab', { active: route.path === '/about' }]"
          @click="goTo('/about')"
        >
          <el-icon :size="16"><InfoFilled /></el-icon>
          <span>{{ $t('nav.about') }}</span>
        </div>
      </div>
      <div class="spacer" />
      <div class="feedback-btn" @click="openFeedback">
        <el-icon :size="16"><ChatLineSquare /></el-icon>
        <span>{{ $t('statusBar.feedback') }}</span>
      </div>
    </div>

    <!-- Main Content -->
    <div class="main-area">
      <!-- Sidebar (vendor + manage pages) -->
      <div v-if="showSidebar" class="sidebar">
        <el-menu :default-active="sidebarActive" @select="handleMenuSelect">
          <!-- Platform switching -->
          <div class="sidebar-section-title">{{ $t('sidebar.platform') }}</div>
          <el-menu-item
            v-for="v in enabledVendors"
            :key="v.name"
            :index="`/vendor/${v.name}`"
          >
            <el-icon><ChatDotRound /></el-icon>
            <span>{{ v.displayName }}</span>
            <el-icon v-if="v.name === activeVendor" class="vendor-check"><Check /></el-icon>
          </el-menu-item>
          <el-divider />
          <!-- Knowledge management -->
          <div class="sidebar-section-title">{{ $t('sidebar.knowledgeManagement') }}</div>
          <el-menu-item index="/manage">
            <el-icon><FolderOpened /></el-icon>
            <span>{{ $t('sidebar.allConversations') }}</span>
          </el-menu-item>
          <el-menu-item index="/manage/tags">
            <el-icon><PriceTag /></el-icon>
            <span>{{ $t('sidebar.tagManagement') }}</span>
          </el-menu-item>
          <!-- Tag tree: expandable list of tags for quick filtering -->
          <div class="tag-tree-toggle" @click="showTagTree = !showTagTree">
            <el-icon :size="12"><component :is="showTagTree ? ArrowDown : ArrowRight" /></el-icon>
            <span>{{ $t('sidebar.browseByTag') }}</span>
          </div>
          <template v-if="showTagTree">
            <el-menu-item
              v-for="tag in tagStore.tags"
              :key="'tag-' + tag.id"
              :index="`/manage/tag/${tag.id}`"
              class="tag-tree-item"
            >
              <span class="tag-dot" :style="{ background: tag.color || '#409eff' }"></span>
              <span>{{ tag.name }}</span>
              <span class="tag-count">{{ tag.conversation_count || 0 }}</span>
            </el-menu-item>
          </template>
          <el-menu-item index="/manage/cards">
            <el-icon><Notebook /></el-icon>
            <span>{{ $t('sidebar.knowledgeCards') }}</span>
          </el-menu-item>
          <el-menu-item index="/manage/notes">
            <el-icon><Document /></el-icon>
            <span>{{ $t('sidebar.knowledgeNotes') }}</span>
          </el-menu-item>
          <el-menu-item index="/manage/cleanup">
            <el-icon><MagicStick /></el-icon>
            <span>{{ $t('sidebar.smartCleanup') }}</span>
          </el-menu-item>
          <el-menu-item index="/manage/topics">
            <el-icon><Connection /></el-icon>
            <span>{{ $t('sidebar.topicClusters') }}</span>
          </el-menu-item>
          <el-menu-item index="/manage/graph">
            <el-icon><Share /></el-icon>
            <span>{{ $t('sidebar.knowledgeGraph') }}</span>
          </el-menu-item>
          <el-menu-item index="/manage/prompts">
            <el-icon><EditPen /></el-icon>
            <span>{{ $t('sidebar.promptTemplates') }}</span>
          </el-menu-item>
          <el-divider />
          <el-menu-item index="/manage?status=archived">
            <el-icon><Box /></el-icon>
            <span>{{ $t('sidebar.archive') }}</span>
          </el-menu-item>
          <el-menu-item index="/manage?status=deleted">
            <el-icon><Delete /></el-icon>
            <span>{{ $t('sidebar.recycle') }}</span>
          </el-menu-item>
        </el-menu>
      </div>

      <!-- Content -->
      <div class="content">
        <router-view />
      </div>
    </div>

    <!-- Status Bar -->
    <div class="status-bar">
      <span v-if="captureStatus">{{ $t('statusBar.autoCapture') }} {{ captureStatus.autoEnabled ? $t('statusBar.enabled') : $t('statusBar.disabled') }}</span>
    </div>

    <!-- LianXia runtime surfaces (Phase E): slider verification + update notice -->
    <SliderChallenge />
    <UpdateNotice />
  </div>
</template>

<script setup lang="ts">
import * as L from "../../shared/logger";
import SliderChallenge from './components/SliderChallenge.vue'
import UpdateNotice from './components/UpdateNotice.vue'
import { ref, computed, onMounted, watch } from 'vue'
import { useRouter, useRoute } from 'vue-router'
import { useI18n } from 'vue-i18n'
import {
  FolderOpened, PriceTag, Notebook, MagicStick, Box, Delete,
  ChatDotRound, Management, Setting, Check, ArrowDown, ArrowRight,
  Connection, Share, ChatLineSquare, InfoFilled, EditPen, UserFilled,
  Document
} from '@element-plus/icons-vue'
import { useTagStore } from '@/stores/tags'
import { ElMessage } from 'element-plus'
import appIcon from './assets/icon.png'

const router = useRouter()
const route = useRoute()
const { t } = useI18n()
const tagStore = useTagStore()

const captureStatus = ref<{ autoEnabled: boolean } | null>(null)
const showTagTree = ref(false)

// Vendor state
const vendorList = ref<{ name: string; displayName: string; enabled: boolean }[]>([])
const activeVendor = ref<string>('')
const isSwitchingVendor = ref(false)

const enabledVendors = computed(() => vendorList.value.filter((v) => v.enabled !== false))

const activeVendorLabel = computed(() => {
  const v = vendorList.value.find(v => v.name === activeVendor.value)
  return v ? v.displayName : t('nav.selectPlatform')
})

const isVendorTabActive = computed(() => route.path.startsWith('/vendor/'))

const showSidebar = computed(() =>
  route.path.startsWith('/manage') || route.path.startsWith('/vendor/')
)

const sidebarActive = computed(() => {
  if (route.path.startsWith('/vendor/')) return route.path
  // Match sidebar items that use query params (e.g. /manage?status=archived)
  if (route.path === '/manage' && route.query.status) {
    return `/manage?status=${route.query.status}`
  }
  return route.path
})

async function goToActiveVendor() {
  L.clog("renderer", '[App] goToActiveVendor activeVendor:', activeVendor.value, 'isVendorTab:', isVendorTabActive.value)
  if (!activeVendor.value) return
  if (!isVendorTabActive.value) {
    try {
      const result = await window.api.vendor.switch(activeVendor.value)
      if (!result.success) {
        L.clogError("renderer", '[App] goToActiveVendor switch failed:', result)
        ElMessage.error(`切换到 ${activeVendorLabel.value} 失败：${result.error?.message || result.error?.code || '未知错误'}`)
        return
      }
    } catch (err: any) {
      L.clogError("renderer", '[App] goToActiveVendor switch threw:', err)
      ElMessage.error(`切换到 ${activeVendorLabel.value} 出错：${err?.message || err}`)
    }
    router.push(`/vendor/${activeVendor.value}`)
  }
}

function goTo(path: string) {
  if (activeVendor.value && isVendorTabActive.value) {
    window.api.vendor.showView(activeVendor.value, false).catch((err) => {
      L.clogError("renderer", '[App] goTo showView(false) failed:', err)
    })
  }
  // Pass active vendor to /manage page so the platform filter defaults correctly
  if (path === '/manage' && activeVendor.value) {
    router.push({ path: '/manage', query: { vendor: activeVendor.value } })
  } else {
    router.push(path)
  }
}

async function openFeedback() {
  try {
    await window.api.feedback.open()
  } catch {
    // ignore — shell.openExternal handles errors internally
  }
}

async function handleMenuSelect(index: string) {
  L.clog("renderer", '[App] handleMenuSelect index:', index, 'activeVendor:', activeVendor.value, 'isVendorTab:', isVendorTabActive.value, 'isSwitching:', isSwitchingVendor.value)
  if (isSwitchingVendor.value) {
    L.clog("renderer", '[App] handleMenuSelect skipped (already switching)')
    return
  }
  if (index.startsWith('/vendor/')) {
    const vendorName = index.replace('/vendor/', '')
    L.clog("renderer", '[App] switching to vendor:', vendorName)
    if (vendorName === activeVendor.value && isVendorTabActive.value) return

    // Hide current vendor view if switching
    if (activeVendor.value && isVendorTabActive.value) {
      window.api.vendor.showView(activeVendor.value, false).catch((err) => {
        L.clogError("renderer", '[App] showView(false) failed:', err)
      })
    }

    const prevVendor = activeVendor.value
    activeVendor.value = vendorName
    isSwitchingVendor.value = true
    try {
      const result = await window.api.vendor.switch(vendorName)
      if (!result.success) {
        throw new Error(result.error?.message || result.error?.code || 'unknown error')
      }
      router.push(index)
    } catch (err: any) {
      L.clogError("renderer", '[App] switch to', vendorName, 'failed:', err)
      ElMessage.error(`切换到 ${vendorName} 失败：${err?.message || err}`)
      // Revert active vendor and restore the previous view so the UI stays consistent
      activeVendor.value = prevVendor
      if (prevVendor) {
        window.api.vendor.switch(prevVendor).catch((e) => {
          L.clogError("renderer", '[App] rollback switch to', prevVendor, 'failed:', e)
        })
      }
    } finally {
      isSwitchingVendor.value = false
    }
  } else {
    // Navigate to manage pages — hide vendor view if on vendor page
    if (activeVendor.value && isVendorTabActive.value) {
      window.api.vendor.showView(activeVendor.value, false).catch((err) => {
        L.clogError("renderer", '[App] handleMenuSelect showView(false) failed:', err)
      })
    }
    // Pass active vendor to /manage page so the platform filter defaults correctly
    if (index === '/manage' && activeVendor.value) {
      router.push({ path: '/manage', query: { vendor: activeVendor.value } })
    } else {
      router.push(index)
    }
  }
}

// Hide vendor views when navigating away
watch(
  () => route.path,
  (path) => {
    if (!path.startsWith('/vendor/') && activeVendor.value) {
      window.api?.vendor?.showView(activeVendor.value, false)
    }
  }
)

onMounted(async () => {
  L.clog("renderer", '[App] onMounted start, window.api keys:', window.api ? Object.keys(window.api).join(',') : 'MISSING')
  // The initial '/' redirect is async; snapshot only after it settles so it is
  // not mistaken for a user navigation during the startup vendor switch.
  await router.isReady()
  const bootRoute = router.currentRoute.value.fullPath
  try {
    const result = await window.api.vendor.list()
    if (result.success && result.data) {
      vendorList.value = result.data
    }
  } catch {
    vendorList.value = [{ name: 'doubao', displayName: '豆包', enabled: true }]
  }

  try {
    const settingResult = await window.api.settings.get('active_vendor')
    if (settingResult.success && settingResult.data) {
      activeVendor.value = settingResult.data
    } else if (vendorList.value.length > 0) {
      activeVendor.value = vendorList.value[0].name
    }
  } catch {
    if (vendorList.value.length > 0) {
      activeVendor.value = vendorList.value[0].name
    }
  }

  // Show the active vendor's BrowserView on startup
  if (activeVendor.value) {
    const startupResult = await window.api.vendor.switch(activeVendor.value)
    if (!startupResult.success) {
      L.clogError("renderer", '[App] startup switch failed:', startupResult)
    }
    // The switch is async. Do not overwrite a route the user (or an E2E spec)
    // selected while the startup chain was still running.
    if (router.currentRoute.value.fullPath === bootRoute) {
      router.push(`/vendor/${activeVendor.value}`)
    } else {
      L.clog("renderer", '[App] startup navigation preserved:', router.currentRoute.value.fullPath)
    }
  }

  try {
    const result = await window.api.capture.status()
    if (result.success) captureStatus.value = result.data
  } catch {
    // ignore
  }

  // Load tags for sidebar tree
  tagStore.fetchTags()
  document.documentElement.dataset.douxiaBooted = '1'
})
</script>

<style>
* {
  margin: 0;
  padding: 0;
  box-sizing: border-box;
}

html, body, #app {
  height: 100%;
  overflow: hidden;
}

.app-container {
  display: flex;
  flex-direction: column;
  height: 100vh;
  background: #f5f7fa;
}

.tab-bar {
  display: flex;
  align-items: center;
  height: 48px;
  background: #fff;
  border-bottom: 1px solid #e4e7ed;
  padding: 0 16px;
  -webkit-app-region: drag;
  user-select: none;
}

.app-title {
  display: flex;
  align-items: center;
  gap: 6px;
  font-size: 16px;
  font-weight: 600;
  color: #303133;
  margin-right: 24px;
  -webkit-app-region: no-drag;
}

.app-icon {
  width: 22px;
  height: 22px;
  object-fit: contain;
}

.tabs {
  display: flex;
  gap: 4px;
  -webkit-app-region: no-drag;
}

.tab {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 8px 16px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
  color: #606266;
  transition: all 0.2s;
}

.tab:hover {
  background: #f0f2f5;
}

.tab.active {
  background: #ecf5ff;
  color: #409eff;
  font-weight: 500;
}

.spacer {
  flex: 1;
}

.main-area {
  display: flex;
  flex: 1;
  overflow: hidden;
}

.sidebar {
  width: 180px;
  background: #fff;
  border-right: 1px solid #e4e7ed;
  overflow-y: auto;
}

.sidebar .el-menu {
  border-right: none;
}

.sidebar-section-title {
  padding: 8px 20px 4px;
  font-size: 12px;
  color: #909399;
  font-weight: 500;
  text-transform: uppercase;
  letter-spacing: 0.5px;
}

.vendor-check {
  margin-left: auto;
  color: #409eff;
  font-size: 14px;
}

.tag-tree-toggle {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 20px;
  font-size: 12px;
  color: #909399;
  cursor: pointer;
  user-select: none;
}

.tag-tree-toggle:hover {
  color: #606266;
}

.tag-tree-item {
  padding-left: 36px !important;
  font-size: 13px;
}

.tag-dot {
  display: inline-block;
  width: 8px;
  height: 8px;
  border-radius: 50%;
  margin-right: 6px;
  flex-shrink: 0;
}

.tag-count {
  margin-left: auto;
  font-size: 11px;
  color: #c0c4cc;
}

.content {
  flex: 1;
  overflow-y: auto;
  padding: 16px;
}

.status-bar {
  height: 24px;
  background: #fff;
  border-top: 1px solid #e4e7ed;
  display: flex;
  align-items: center;
  padding: 0 16px;
  font-size: 12px;
  color: #909399;
}

.feedback-btn {
  display: flex;
  align-items: center;
  gap: 6px;
  padding: 6px 14px;
  border-radius: 6px;
  cursor: pointer;
  font-size: 14px;
  color: #606266;
  transition: all 0.2s;
  user-select: none;
  -webkit-app-region: no-drag;
}

.feedback-btn:hover {
  background: #ecf5ff;
  color: #409eff;
}
</style>
