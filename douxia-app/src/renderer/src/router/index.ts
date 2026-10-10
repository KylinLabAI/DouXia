import { createRouter, createWebHashHistory } from 'vue-router'

const router = createRouter({
  history: createWebHashHistory(),
  routes: [
    {
      path: '/',
      redirect: '/vendor/doubao'
    },
    {
      path: '/doubao',
      redirect: '/vendor/doubao'
    },
    {
      path: '/vendor/:vendorName',
      name: 'vendor-chat',
      component: () => import('@/views/VendorChat.vue'),
      props: true
    },
    {
      path: '/manage',
      name: 'manage',
      component: () => import('@/views/ConversationList.vue')
    },
    {
      path: '/manage/tag/:tagId',
      name: 'manage-by-tag',
      component: () => import('@/views/ConversationList.vue'),
      props: true
    },
    {
      path: '/manage/detail/:id',
      name: 'conversation-detail',
      component: () => import('@/views/ConversationDetail.vue')
    },
    {
      path: '/manage/tags',
      name: 'tags',
      component: () => import('@/views/TagManager.vue')
    },
    {
      path: '/manage/cards',
      name: 'cards',
      component: () => import('@/views/KnowledgeCards.vue')
    },
    {
      path: '/manage/notes',
      name: 'knowledge-notes',
      component: () => import('@/views/KnowledgeNotes.vue')
    },
    {
      path: '/manage/cleanup',
      name: 'cleanup',
      component: () => import('@/views/SmartCleanup.vue')
    },
    {
      path: '/manage/topics',
      name: 'topics',
      component: () => import('@/views/TopicClusters.vue')
    },
    {
      path: '/manage/graph',
      name: 'knowledge-graph',
      component: () => import('@/views/KnowledgeGraph.vue')
    },
    {
      path: '/manage/prompts',
      name: 'prompts',
      component: () => import('@/views/PromptManager.vue')
    },
    {
      path: '/settings',
      name: 'settings',
      component: () => import('@/views/Settings.vue')
    },
    {
      path: '/account',
      name: 'account',
      component: () => import('@/views/Account.vue')
    },
    {
      path: '/about',
      name: 'about',
      component: () => import('@/views/About.vue')
    },
    {
      path: '/error',
      name: 'error',
      component: () => import('@/views/ErrorPage.vue')
    }
  ]
})

export default router
