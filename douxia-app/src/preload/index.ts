import { contextBridge, ipcRenderer } from 'electron'

// TODO-036: the view-state contract crosses the preload boundary verbatim.
interface VendorViewStateSnapshot {
  vendor: string
  state: 'loading' | 'ready' | 'failed'
  url: string
  errorCode?: number
  errorDescription?: string
}

// TODO-037: typed import result so the renderer can explain a skipped capture.
// TODO-038 / TODO-040: coverage-aware — the importer compares captured IDs
// against group-eligible API conversations and reports `partial` with counts.
interface GroupCaptureSummary {
  status: 'ok' | 'partial' | 'unavailable'
  reason: 'VIEW_NOT_READY' | 'NO_PROJECT_SECTION' | 'DOM_NOT_READY' | 'NO_CHAT_LINKS' | 'TIMEOUT' | 'CANCELLED' | 'PARTIAL_COVERAGE' | null
  folders: number
  ids: number
  expected: number
  captured: number
  missing: number
}

interface ImportAllResult {
  total: number
  imported: number
  skipped: number
  errors: number
  errorDetails?: string[]
  cancelled: boolean
  mode?: 'full' | 'titles' | 'messages'
  groupCapture: GroupCaptureSummary
}

// Expose API to the renderer process (management UI)
contextBridge.exposeInMainWorld('api', {
  // Conversations
  conversations: {
    list: (params: any) => ipcRenderer.invoke('conversations:list', params),
    groups: (vendor?: string, status?: string) =>
      ipcRenderer.invoke('conversations:groups', vendor, status),
    get: (id: string) => ipcRenderer.invoke('conversations:get', id),
    batchDelete: (ids: string[]) => ipcRenderer.invoke('conversations:batch-delete', ids),
    batchArchive: (ids: string[]) => ipcRenderer.invoke('conversations:batch-archive', ids),
    batchStatus: (ids: string[], status: string) => ipcRenderer.invoke('conversations:batch-status', ids, status),
    restore: (ids: string[]) => ipcRenderer.invoke('conversations:restore', ids),
    purge: (ids: string[]) => ipcRenderer.invoke('conversations:purge', ids),
    purgeAll: () => ipcRenderer.invoke('conversations:purge-all'),
    search: (params: any) => ipcRenderer.invoke('conversations:search', params)
  },

  // Doubao sync (backward compatibility — prefer vendor.* for new code)
  doubao: {
    syncDelete: (doubaoIds: string[]) => ipcRenderer.invoke('doubao:sync-delete', doubaoIds),
    probeDeleteMenu: (doubaoId: string) => ipcRenderer.invoke('doubao:probe-delete-menu', doubaoId),
    showView: (show: boolean) => ipcRenderer.invoke('doubao:show-view', show),
    startNetworkCapture: () => ipcRenderer.invoke('doubao:start-network-capture'),
    getCapturedRequests: () => ipcRenderer.invoke('doubao:get-captured-requests'),
    diagnoseDom: () => ipcRenderer.invoke('doubao:diagnose-dom'),
    onSyncProgress: (callback: (data: any) => void) => {
      ipcRenderer.on('doubao:sync-delete-progress', (_e, data) => callback(data))
    }
  },

  // Vendor-agnostic platform operations (multi-vendor)
  vendor: {
    list: () => ipcRenderer.invoke('vendor:list'),
    setEnabled: (vendorName: string, enabled: boolean) =>
      ipcRenderer.invoke('vendor:set-enabled', vendorName, enabled),
    syncDelete: (vendorName: string, vendorIds: string[]) =>
      ipcRenderer.invoke('vendor:sync-delete', vendorName, vendorIds),
    showView: (vendorName: string, show: boolean) =>
      ipcRenderer.invoke('vendor:show-view', vendorName, show),
    switch: (vendorName: string) =>
      ipcRenderer.invoke('vendor:switch', vendorName),
    viewState: (vendorName: string): Promise<VendorViewStateSnapshot> =>
      ipcRenderer.invoke('vendor:view-state', vendorName),
    onViewStateChanged: (callback: (snapshot: VendorViewStateSnapshot) => void) => {
      const handler = (_e: unknown, snapshot: VendorViewStateSnapshot) => callback(snapshot)
      ipcRenderer.on('vendor:view-state-changed', handler)
      return () => ipcRenderer.removeListener('vendor:view-state-changed', handler)
    },
    onSyncProgress: (callback: (data: any) => void) => {
      ipcRenderer.on('vendor:sync-delete-progress', (_e, data) => callback(data))
    }
  },

  // Tags
  tags: {
    list: () => ipcRenderer.invoke('tags:list'),
    create: (name: string, color?: string) => ipcRenderer.invoke('tags:create', name, color),
    update: (id: number, data: any) => ipcRenderer.invoke('tags:update', id, data),
    delete: (id: number) => ipcRenderer.invoke('tags:delete', id),
    batchAssign: (conversationIds: string[], tagIds: number[]) =>
      ipcRenderer.invoke('tags:batch-assign', conversationIds, tagIds),
    batchRemove: (conversationIds: string[], tagIds: number[]) =>
      ipcRenderer.invoke('tags:batch-remove', conversationIds, tagIds)
  },

  // Knowledge cards
  cards: {
    list: (params: any) => ipcRenderer.invoke('cards:list', params),
    get: (id: number) => ipcRenderer.invoke('cards:get', id),
    update: (id: number, data: any) => ipcRenderer.invoke('cards:update', id, data),
    delete: (id: number) => ipcRenderer.invoke('cards:delete', id)
  },

  // Export
  export: {
    markdown: (conversationId: string) => ipcRenderer.invoke('export:markdown', conversationId),
    html: (conversationId: string) => ipcRenderer.invoke('export:html', conversationId),
    pdf: (conversationId: string) => ipcRenderer.invoke('export:pdf', conversationId),
    snippet: (conversationId: string) => ipcRenderer.invoke('export:snippet', conversationId),
    cardMarkdown: (cardId: number) => ipcRenderer.invoke('export:card-markdown', cardId),
    batchMarkdown: (conversationIds: string[]) => ipcRenderer.invoke('export:batch-markdown', conversationIds),
    setDefaultDir: () => ipcRenderer.invoke('export:set-default-dir'),
    getDefaultDir: () => ipcRenderer.invoke('export:get-default-dir'),
    clearDefaultDir: () => ipcRenderer.invoke('export:clear-default-dir')
  },

  // Knowledge notes (Phase 1: generation, Phase 2: three shapes + preview, Phase 3: history + git + CLI)
  notes: {
    generate: (req: { conversationIds: string[]; format?: string; autoPush?: boolean }) =>
      ipcRenderer.invoke('notes:generate', req),
    preview: (req: { conversationIds: string[]; format?: string }) =>
      ipcRenderer.invoke('notes:preview', req),
    configGet: () => ipcRenderer.invoke('notes:config-get'),
    configSet: (entries: Record<string, string | boolean>) =>
      ipcRenderer.invoke('notes:config-set', entries),
    // TODO-007: the same picker doubles as the skill sync source chooser.
    pickFolder: (title?: string) => ipcRenderer.invoke('notes:pick-folder', title),
    // TODO-007: refresh the embedded create-knowledge-doc skill from a local folder.
    syncSkill: (sourceDir: string) => ipcRenderer.invoke('notes:sync-skill', { sourceDir }),
    list: (params?: { page?: number; pageSize?: number }) =>
      ipcRenderer.invoke('notes:list', params),
    openFolder: (id: number) => ipcRenderer.invoke('notes:open-folder', id),
    openFile: (id: number, relPath: string) =>
      ipcRenderer.invoke('notes:open-file', { id, relPath }),
    // TODO-012: read a note file back for the in-app preview dialog.
    getContent: (id: number, relPath: string) =>
      ipcRenderer.invoke('notes:get-content', { id, relPath }),
    regenerate: (id: number) => ipcRenderer.invoke('notes:regenerate', id),
    deleteRecord: (id: number) => ipcRenderer.invoke('notes:delete-record', id),
    hasDocMap: (conversationIds: string[]) =>
      ipcRenderer.invoke('notes:has-doc-map', conversationIds),
    outdatedMap: (conversationIds: string[]) =>
      ipcRenderer.invoke('notes:outdated-map', conversationIds),
    listByConversation: (conversationId: string) =>
      ipcRenderer.invoke('notes:list-by-conversation', conversationId),
    // Plan §12.4 — same unsubscribe pattern as capture.onImportProgress.
    onProgress: (callback: (ev: any) => void) => {
      const handler = (_e: any, ev: any) => callback(ev)
      ipcRenderer.on('notes:on-progress', handler)
      return () => ipcRenderer.removeListener('notes:on-progress', handler)
    }
  },

  // Logger (renderer → main L0 file sink bridge)
  logger: {
    forward: (rec: any) => ipcRenderer.send('log:forward', rec)
  },

  // Settings
  settings: {
    get: (key: string) => ipcRenderer.invoke('settings:get', key),
    set: (key: string, value: string) => ipcRenderer.invoke('settings:set', key, value),
    getAll: () => ipcRenderer.invoke('settings:get-all'),
    // AI profiles (TODO-043): profile lifecycle + ZhiXia discovery + real-turn
    // connection probe. Keys are staged into KylinKeystore in the main
    // process — profile rows carry `hasKey` only, never a key value.
    getAiProfiles: () => ipcRenderer.invoke('settings:get-ai-profiles'),
    saveAiProfile: (draft: unknown, draftKey: string | null, confirmKeyOverwrite?: boolean) =>
      ipcRenderer.invoke('settings:save-ai-profile', draft, draftKey, confirmKeyOverwrite),
    switchAiProfile: (name: string) => ipcRenderer.invoke('settings:switch-ai-profile', name),
    deleteAiProfile: (name: string) => ipcRenderer.invoke('settings:delete-ai-profile', name),
    zhixiaDiscover: () => ipcRenderer.invoke('settings:zhixia-discover'),
    zhixiaModels: (agent: string) => ipcRenderer.invoke('settings:zhixia-models', agent),
    testAiConnection: (draft: unknown, draftKey?: string) => ipcRenderer.invoke('settings:test-ai-connection', draft, draftKey),
    secretHealth: () => ipcRenderer.invoke('settings:secret-health')
  },

  // Database
  db: {
    backup: () => ipcRenderer.invoke('db:backup'),
    restore: (backupPath?: string) => ipcRenderer.invoke('db:restore', backupPath),
    stats: () => ipcRenderer.invoke('db:stats'),
    getPath: () => ipcRenderer.invoke('db:get-path'),
    setPath: () => ipcRenderer.invoke('db:set-path'),
    restoreDefaultPath: () => ipcRenderer.invoke('db:restore-default-path')
  },

  // Debug
  debug: {
    openDevTools: () => ipcRenderer.invoke('debug:open-devtools'),
    openVendorDevTools: (vendorName: string) =>
      ipcRenderer.invoke('debug:open-vendor-devtools', vendorName),
    inspectVendorDom: (vendorName: string, pagePath?: string) =>
      ipcRenderer.invoke('debug:inspect-vendor-dom', vendorName, pagePath),
    deepProbeVendor: (vendorName: string) =>
      ipcRenderer.invoke('debug:deep-probe-vendor', vendorName)
  },

  // Capture
  capture: {
    manual: () => ipcRenderer.invoke('capture:manual'),
    importAll: (mode?: 'full' | 'titles' | 'messages'): Promise<ImportAllResult> =>
      ipcRenderer.invoke('capture:import-all', mode),
    cancelImport: () => ipcRenderer.invoke('capture:cancel-import'),
    importAllVendor: (vendorName: string, mode?: 'full' | 'titles' | 'messages') =>
      ipcRenderer.invoke('capture:import-all-vendor', vendorName, mode),
    status: () => ipcRenderer.invoke('capture:status'),
    onCaptured: (callback: (data: any) => void) => {
      const handler = (_e: any, data: any) => callback(data)
      ipcRenderer.on('capture:new-conversation', handler)
      return () => ipcRenderer.removeListener('capture:new-conversation', handler)
    },
    onImportProgress: (callback: (data: any) => void) => {
      const handler = (_e: any, data: any) => callback(data)
      ipcRenderer.on('capture:import-progress', handler)
      return () => ipcRenderer.removeListener('capture:import-progress', handler)
    }
  },

  // AI
  ai: {
    classify: (conversationIds: string[]) => ipcRenderer.invoke('ai:classify', conversationIds),
    summarize: (conversationId: string) => ipcRenderer.invoke('ai:summarize', conversationId),
    suggestCleanup: () => ipcRenderer.invoke('ai:suggest-cleanup'),
    extractKnowledge: (conversationIds: string[]) => ipcRenderer.invoke('ai:extract-knowledge', conversationIds),
    cluster: () => ipcRenderer.invoke('ai:cluster')
  },

  // Prompt templates
  prompts: {
    list: () => ipcRenderer.invoke('prompts:list'),
    update: (key: string, prompt: string) => ipcRenderer.invoke('prompts:update', key, prompt),
    reset: (key: string) => ipcRenderer.invoke('prompts:reset', key)
  },

  // App info — getVersion resolves to the { success, data: { version, commit } }
  // envelope (TODO-018; commit is the build-time git SHA or 'unknown').
  app: {
    getVersion: (): Promise<{ success: boolean; data?: { version: string; commit: string } }> =>
      ipcRenderer.invoke('app:getVersion')
  },

  // Feedback
  feedback: {
    open: () => ipcRenderer.invoke('feedback:open')
  },

  // LAN Sharing
  share: {
    start: () => ipcRenderer.invoke('share:start'),
    stop: () => ipcRenderer.invoke('share:stop'),
    status: () => ipcRenderer.invoke('share:status')
  },

  // LianXia BaaS integration (新增，不影响既有厂商)
  lianxia: {
    getConfig: () => ipcRenderer.invoke('lianxia:get-config'),
    getDevice: () => ipcRenderer.invoke('lianxia:get-device'),
    registerAnonymous: () => ipcRenderer.invoke('lianxia:register-anonymous'),
    // Upgrade the anonymous (trial) identity to a full account, in place.
    upgradeAccount: (input: unknown) => ipcRenderer.invoke('lianxia:upgrade-account', input),
    // Sign in with an existing account (TODO-023). Named to avoid colliding
    // with the OAuth `login(provider)` bridge below.
    signInWithPassword: (input: { contact: string; password: string }) =>
      ipcRenderer.invoke('lianxia:password-login', input),
    // OAuth: `login` runs the full browser round-trip (deep link); the
    // authorize-url + callback pair stays as the manual paste fallback.
    // `oauthProviders` is the capability probe (TODO-021); `refresh` drops
    // the short cache so the manual Retry sees the service as it is now.
    login: (provider: 'github' | 'wechat') => ipcRenderer.invoke('lianxia:login', provider),
    oauthProviders: (refresh = false) => ipcRenderer.invoke('lianxia:oauth-providers', { refresh }),
    oauthStatus: () => ipcRenderer.invoke('lianxia:oauth-status'),
    oauthAuthorizeUrl: (provider: 'github' | 'wechat') =>
      ipcRenderer.invoke('lianxia:oauth-authorize-url', provider),
    oauthCallback: (provider: 'github' | 'wechat', code: string, state?: string) =>
      ipcRenderer.invoke('lianxia:oauth-callback', provider, code, state),
    logout: () => ipcRenderer.invoke('lianxia:logout'),
    licenseStatus: () => ipcRenderer.invoke('lianxia:license-status'),
    deviceIdentityStatus: () => ipcRenderer.invoke('lianxia:device-identity-status'),
    licenseRefresh: () => ipcRenderer.invoke('lianxia:license-refresh'),
    licenseActivate: (keyCode: string) => ipcRenderer.invoke('lianxia:license-activate', keyCode),
    // Update lifecycle (main-side state; the renderer never passes paths).
    updateCheck: () => ipcRenderer.invoke('lianxia:update-check'),
    updateDownload: () => ipcRenderer.invoke('lianxia:update-download'),
    updateInstall: () => ipcRenderer.invoke('lianxia:update-install'),
    // Slider challenge (the flow lives in the main process).
    sliderPending: () => ipcRenderer.invoke('lianxia:slider-pending'),
    sliderSolve: (solution: unknown) => ipcRenderer.invoke('lianxia:slider-solve', solution),
    sliderCancel: () => ipcRenderer.invoke('lianxia:slider-cancel'),
    // Pushed events from the main process.
    onSliderChallenge: (cb: (payload: { challenge: unknown; rejected: boolean }) => void) => {
      const l = (_e: unknown, payload: { challenge: unknown; rejected: boolean }) => cb(payload)
      ipcRenderer.on('lianxia:slider-challenge', l)
      return () => ipcRenderer.removeListener('lianxia:slider-challenge', l)
    },
    onSliderDismiss: (cb: (payload: { reason: string }) => void) => {
      const l = (_e: unknown, payload: { reason: string }) => cb(payload)
      ipcRenderer.on('lianxia:slider-dismiss', l)
      return () => ipcRenderer.removeListener('lianxia:slider-dismiss', l)
    },
    onStatusChanged: (cb: (payload: { reason: string }) => void) => {
      const l = (_e: unknown, payload: { reason: string }) => cb(payload)
      ipcRenderer.on('lianxia:status-changed', l)
      return () => ipcRenderer.removeListener('lianxia:status-changed', l)
    },
    onUpdateAvailable: (cb: (update: unknown) => void) => {
      const l = (_e: unknown, update: unknown) => cb(update)
      ipcRenderer.on('lianxia:update-available', l)
      return () => ipcRenderer.removeListener('lianxia:update-available', l)
    },
    onUpdateProgress: (cb: (progress: unknown) => void) => {
      const l = (_e: unknown, progress: unknown) => cb(progress)
      ipcRenderer.on('lianxia:update-progress', l)
      return () => ipcRenderer.removeListener('lianxia:update-progress', l)
    },
    onUpdateReady: (cb: (payload: { path: string; version?: string }) => void) => {
      const l = (_e: unknown, payload: { path: string; version?: string }) => cb(payload)
      ipcRenderer.on('lianxia:update-ready', l)
      return () => ipcRenderer.removeListener('lianxia:update-ready', l)
    }
  },
})
