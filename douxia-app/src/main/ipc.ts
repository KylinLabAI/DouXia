import * as L from "../shared/logger";
import {
  normalizeConversationTitle,
  extractTitleAndCreateTime,
  extractDoubaoProjectId,
  parseDoubaoProjectListPage,
  buildDoubaoProjectGroupResult,
  mergeDoubaoGroupCaptureResults,
  type DoubaoProjectRecord,
} from "../shared/doubao-import";
import { collectAttachmentsFromMessageContent, type AttachmentCandidate } from "../shared/message-attachments"
import { materializeAttachments } from "./attachments"
import { ipcMain, BrowserView, BrowserWindow, app, dialog, shell } from 'electron'
import { copyFileSync, existsSync, mkdirSync, readFileSync, statSync, writeFileSync } from 'fs'
import { spawn } from 'child_process'
import { join, dirname, resolve } from 'path'
import * as os from 'os'
import { createHash } from 'crypto'
import { v4 as uuidv4 } from 'uuid'
import {
  listConversations,
  listConversationGroups,
  applyConversationGroupMapping,
  getConversation,
  getConversationByDoubaoId,
  getConversationByVendorId,
  hasCorruptRoles,
  getLocalTimestampMapByVendor,
  getLocalTitleMap,
  searchConversations,
  batchUpdateStatus,
  purgeConversations,
  upsertConversation,
  upsertConversationMeta,
  updateConversationTimestamps,
  updateConversationTimestampsByVendor,
  listTags,
  createTag,
  updateTag,
  deleteTag,
  batchAssignTags,
  batchRemoveTags,
  listKnowledgeCards,
  getKnowledgeCard,
  createKnowledgeCard,
  updateKnowledgeCard,
  deleteKnowledgeCard,
  listGeneratedNotes,
  getGeneratedNote,
  deleteGeneratedNote,
  getNoteDocCountMap,
  updateConversationSummary,
  getSetting,
  setSetting,
  getAllSettings,
  getSettingMasked,
  getSecretStorageHealth,
  getDbStats,
  fixBadTitles,
  listPromptTemplates,
  updatePromptTemplate,
  resetPromptTemplate,
  getPrompt,
  purgeAllDeletedConversations,
  getDb,
  getNewestMessageContent,
  updateMaxMsgIndex
} from './database'
import { getEngine, getAllVendorInfo } from './engines/registry'
import { vendorViewStates } from './vendor-view-state'
import { ensureVendorViewReady as ensureVendorViewReadyCore } from './vendor-view-ready'
import {
  buildGroupCaptureSummary,
  evaluateGroupCoverage,
  MISSING_ID_SAMPLE_LIMIT,
  planGroupMapping,
  unavailableGroupCapture,
  type GroupCaptureResult,
} from '../shared/group-capture'
import { createGroupCaptureRequest } from './group-capture-request'
import {
  clearPendingDoubaoGroupSyncIfCovered,
  getPendingDoubaoGroupSync,
  setPendingDoubaoGroupSync,
  shouldAttachDoubaoViewForRetry,
  takePendingGroupSyncAttempt,
} from './doubao-group-sync'
import {
  classifyConversations,
  summarizeConversation,
  suggestCleanup,
  extractKnowledge,
  clusterTopics
} from './ai-engine'
import {
  ensureAiProfilesMigrated,
  getAiProfiles,
  saveAiProfile,
  switchAiProfile,
  deleteAiProfile
} from './ai-profiles'
import { listZhixiaAgents, listZhixiaModels, probeConnection } from './zhixia'
import {
  exportMarkdown,
  exportHtml,
  exportPdf,
  exportCardMarkdown,
  generateSnippet,
  batchExportMarkdown
} from './export'
import {
  generateNote,
  previewNote,
  NOTE_KEYS,
  NOTE_DEFAULTS,
  type GenerateRequest,
  type NoteProgressEvent
} from './notes/generate'
import { getNoteOutdatedMap, listNotesForConversation, withOutdated } from './notes/status'
import { defaultSkillSourceDir, syncSkillFromSource } from './notes/sync'
import { isInsideRoot } from './notes/format'
import { startShareServer, stopShareServer, isShareServerRunning, getShareUrl } from './share-server'
import { dbPath as defaultDbPath, desktopPath } from './paths'
import { resolveConfig } from './lianxia/config'
import { getDeviceIdentityStatus } from './lianxia/session'
import {
  getDeviceFingerprint,
  osType,
  registerAnonymousFlow,
  refreshProfile,
  oauthAuthorizeUrl,
  oauthCallback,
  logout,
  upgradeAnonymousAccount,
  signInWithPassword,
  fetchOAuthProviders,
  resetOAuthProviderCache,
  isProviderNotConfiguredError,
  currentLicenseView,
  refreshLicense,
  activateLicense,
  coreFeatureBlockReason,
  checkForUpdate,
  upgradePlatform,
  downloadUpdate,
  buildUpdateDestPath,
  installUpdate,
  type InstallDeps,
  recordUpdate,
  getLastUpdate,
  recordPendingUpdatePath,
  getPendingUpdatePath,
  isUpdateDownloading,
  setUpdateDownloading,
  runWithSlider,
  beginOAuthFlow,
  isOAuthProvider,
  getDisplayedChallenge,
  getLastSliderRejection,
  resolveSlider,
  cancelSlider,
} from './lianxia'

// Full 40-char git commit SHA baked in at build time by electron.vite.config.ts
// (`process.env.DOUXIA_GIT_COMMIT` is replaced at compile time). Falls back to
// 'unknown' when the build had no git metadata; the About page shows the first
// 7 chars (TODO-018).
const GIT_COMMIT: string = process.env.DOUXIA_GIT_COMMIT ?? 'unknown'

function ok<T>(data: T) {
  return { success: true, data }
}

function fail(code: string, message: string) {
  return { success: false, error: { code, message } }
}

// ─── TODO-036: vendor view load-state helpers ──────────────────────
// The gate itself lives in the Electron-free `vendor-view-ready` module so the
// retry contract is unit-testable. Both `vendor:switch` and
// `vendor:show-view(show=true)` go through this thin main-process adapter.
async function ensureVendorViewReady(
  vendorName: string,
  view: BrowserView,
): Promise<{ ready: boolean; message?: string }> {
  return ensureVendorViewReadyCore({
    vendorName,
    homeUrl: getEngine(vendorName)?.homeUrl || vendorViewStates.snapshot(vendorName).url,
    view,
    store: vendorViewStates,
    logger: {
      info: (message) => L.clog("ipc", message),
      error: (message) => L.clogError("ipc", message),
    },
  })
}

/** Fire-and-forget push to the renderer (slider challenge, update progress). */
function sendToMainWindow(channel: string, payload: unknown): void {
  const win = (global as any).__mainWindow as BrowserWindow | null
  if (!win || win.isDestroyed()) return
  try {
    win.webContents.send(channel, payload)
  } catch {
    /* window closing — nothing to deliver to */
  }
}

export function registerIpcHandlers(): void {
  // Renderer/preload → main log forwarding: lands full envelopes in the L0 file sink.
  ipcMain.on('log:forward', (_e, rec) => {
    L.forward(rec)
  })

  // Fix bad titles on startup (one-time repair)
  try {
    const titlesFixed = fixBadTitles()
    if (titlesFixed > 0) {
      L.clog("ipc", `[startup] Fixed ${titlesFixed} conversation titles`)
    }
  } catch (err) {
    L.clogWarn("ipc", '[startup] fixBadTitles failed:', err)
  }

  // ─── App ───────────────────────────────────────────

  ipcMain.handle('app:getVersion', () => ok({ version: app.getVersion(), commit: GIT_COMMIT }))

  // ─── Conversations ────────────────────────────────

  ipcMain.handle('conversations:list', async (_e, params) => {
    try {
      return ok(listConversations(params))
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  // Distinct platform groups for the list-view group filter dropdown
  ipcMain.handle('conversations:groups', async (_e, vendor?: string, status?: string) => {
    try {
      return ok(listConversationGroups(vendor, status))
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('conversations:get', async (_e, id: string) => {
    try {
      const conv = getConversation(id)
      if (!conv) return fail('NOT_FOUND', 'Conversation not found')
      return ok(conv)
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('conversations:batch-delete', async (_e, ids: string[]) => {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) {
      // TODO-045: a gate-blocked attempt must be distinguishable in the trace
      // from a click that never reached IPC. Fail-closed response stays intact.
      L.warn("ipc", '[delete] Gate blocked conversations:batch-delete', {
        operation: 'conversations:batch-delete',
        count: Array.isArray(ids) ? ids.length : 0,
        reason: gate,
      })
      return fail('LICENSE_GATE', gate)
    }
    try {
      L.clog("ipc", '[delete] Deleting conversations:', ids)
      const count = batchUpdateStatus(ids, 'deleted')
      L.clog("ipc", '[delete] Deleted count:', count)
      return ok({ deletedCount: count })
    } catch (err: any) {
      L.errorWithStack("ipc", '[delete] Error', err, 'DB_ERROR')
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('conversations:batch-archive', async (_e, ids: string[]) => {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) return fail('LICENSE_GATE', gate)
    try {
      const count = batchUpdateStatus(ids, 'archived')
      return ok({ archivedCount: count })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('conversations:batch-status', async (_e, ids: string[], status: string) => {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) return fail('LICENSE_GATE', gate)
    try {
      const count = batchUpdateStatus(ids, status)
      return ok({ updatedCount: count })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('conversations:restore', async (_e, ids: string[]) => {
    try {
      const count = batchUpdateStatus(ids, 'active')
      return ok({ restoredCount: count })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('conversations:purge', async (_e, ids: string[]) => {
    try {
      const count = purgeConversations(ids)
      return ok({ purgedCount: count })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('conversations:purge-all', async () => {
    try {
      const count = purgeAllDeletedConversations()
      return ok({ purgedCount: count })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('conversations:search', async (_e, params) => {
    try {
      return ok(searchConversations(params))
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  // ─── Doubao View ──────────────────────────────────

  ipcMain.handle('doubao:show-view', async (_e, show: boolean) => {
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    const doubaoView = (global as any).__doubaoView as BrowserView | null
    if (!mainWindow || !doubaoView) return

    if (show) {
      const bounds = mainWindow.getContentBounds()
      // Leave space for the top tab bar (~48px) and sidebar (~200px)
      doubaoView.setBounds({
        x: 0,
        y: 48,
        width: bounds.width,
        height: bounds.height - 48
      })
    } else {
      doubaoView.setBounds({ x: 0, y: 0, width: 0, height: 0 })
    }
  })

  // --- Network capture: intercept doubao API calls to learn delete protocol ---
  ipcMain.handle('doubao:start-network-capture', async () => {
    const doubaoView = (global as any).__doubaoView as BrowserView | null
    if (!doubaoView) return fail('VIEW_NOT_READY', 'Doubao view not ready')

    const captured: any[] = []
    ;(global as any).__capturedRequests = captured

    // Monkey-patch fetch and XMLHttpRequest in the page to capture request bodies
    await doubaoView.webContents.executeJavaScript(`
      (() => {
        if (window.__netCaptureActive) return;
        window.__netCaptureActive = true;
        window.__capturedAPICalls = [];

        // Patch fetch
        const origFetch = window.fetch;
        window.fetch = async function(...args) {
          const req = args[0];
          const opts = args[1] || {};
          const url = typeof req === 'string' ? req : (req.url || '');
          let body = null;
          if (opts.body) {
            try { body = typeof opts.body === 'string' ? opts.body : JSON.stringify(opts.body); } catch(e) { body = String(opts.body); }
          } else if (req && typeof req !== 'string' && req.body) {
            try {
              const cloned = req.clone();
              body = await cloned.text();
            } catch(e) {}
          }
          const entry = {
            type: 'fetch',
            url: url,
            method: opts.method || 'GET',
            headers: opts.headers ? JSON.parse(JSON.stringify(opts.headers)) : {},
            body: body,
            timestamp: Date.now()
          };
          window.__capturedAPICalls.push(entry);
          L.clog("ipc", '[net-capture] fetch:', entry.method, url, body ? body.substring(0, 500) : '');
          const resp = await origFetch.apply(this, args);
          // Capture response
          try {
            const cloned = resp.clone();
            const respText = await cloned.text();
            entry.response = respText.substring(0, 2000);
            entry.status = resp.status;
            L.clog("ipc", '[net-capture] response:', resp.status, respText.substring(0, 500));
          } catch(e) {}
          return resp;
        };

        // Patch XMLHttpRequest
        const origOpen = XMLHttpRequest.prototype.open;
        const origSend = XMLHttpRequest.prototype.send;
        const origSetHeader = XMLHttpRequest.prototype.setRequestHeader;
        XMLHttpRequest.prototype.open = function(method, url, ...rest) {
          this.__captureMethod = method;
          this.__captureUrl = url;
          this.__captureHeaders = {};
          return origOpen.apply(this, [method, url, ...rest]);
        };
        XMLHttpRequest.prototype.setRequestHeader = function(name, value) {
          if (this.__captureHeaders) this.__captureHeaders[name] = value;
          return origSetHeader.apply(this, [name, value]);
        };
        XMLHttpRequest.prototype.send = function(body) {
          const entry = {
            type: 'xhr',
            url: this.__captureUrl,
            method: this.__captureMethod,
            headers: this.__captureHeaders || {},
            body: body ? String(body).substring(0, 2000) : null,
            timestamp: Date.now()
          };
          window.__capturedAPICalls.push(entry);
          L.clog("ipc", '[net-capture] XHR:', entry.method, entry.url, body ? String(body).substring(0, 500) : '');
          L.clog("ipc", '[net-capture] XHR headers:', JSON.stringify(entry.headers));
          this.addEventListener('load', () => {
            try {
              entry.response = this.responseText.substring(0, 2000);
              entry.status = this.status;
              L.clog("ipc", '[net-capture] XHR response:', this.status, this.responseText.substring(0, 500));
            } catch(e) {}
          });
          return origSend.apply(this, [body]);
        };
        L.clog("ipc", '[net-capture] Network capture started');
      })()
    `)

    L.clog("ipc", '[net-capture] Network capture activated on doubao view')
    return ok({ message: 'Network capture started. Delete a conversation on doubao, then call doubao:get-captured-requests' })
  })

  ipcMain.handle('doubao:get-captured-requests', async () => {
    const doubaoView = (global as any).__doubaoView as BrowserView | null
    if (!doubaoView) return fail('VIEW_NOT_READY', 'Doubao view not ready')

    const captured = await doubaoView.webContents.executeJavaScript(`
      JSON.parse(JSON.stringify(window.__capturedAPICalls || []))
    `)

    L.clog("ipc", `[net-capture] Retrieved ${captured.length} captured requests`)
    for (const req of captured) {
      L.clog("ipc", `[net-capture] ${req.type} ${req.method} ${req.url}`)
      if (req.body) L.clog("ipc", `[net-capture]   body: ${req.body.substring(0, 500)}`)
      if (req.response) L.clog("ipc", `[net-capture]   resp: ${req.response.substring(0, 500)}`)
    }

    return ok({ requests: captured })
  })

  ipcMain.handle('doubao:sync-delete', async (_e, doubaoIds: string[]) => {
    const doubaoView = (global as any).__doubaoView as BrowserView | null
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (!doubaoView || !mainWindow) return fail('VIEW_NOT_READY', 'Doubao view not ready')

    let successCount = 0
    const failedIds: string[] = []

    // Step 1: Extract the query params doubao uses for API calls
    // We do this by intercepting XHR and finding the common query string
    const queryStr = await doubaoView.webContents.executeJavaScript(`
      (() => {
        // Method 1: Check if we already captured params from network interceptor
        if (window.__capturedAPICalls) {
          for (const call of window.__capturedAPICalls) {
            if (call.url && call.url.includes('/im/')) {
              const qIdx = call.url.indexOf('?');
              if (qIdx > 0) return call.url.substring(qIdx);
            }
          }
        }

        // Method 2: Look for params embedded in the page via Performance API
        const entries = performance.getEntriesByType('resource');
        for (const e of entries) {
          if (e.name && e.name.includes('/im/chain/recent_conv')) {
            const qIdx = e.name.indexOf('?');
            if (qIdx > 0) {
              // Strip the domain part if present
              const url = new URL(e.name, window.location.origin);
              return url.search;
            }
          }
        }

        // Method 3: Look for any doubao API call with version_code param
        for (const e of entries) {
          if (e.name && e.name.includes('version_code=') && e.name.includes('device_id=')) {
            const url = new URL(e.name, window.location.origin);
            return url.search;
          }
        }

        return '';
      })()
    `)

    L.clog("ipc", `[sync-delete] Extracted query params: ${queryStr ? queryStr.substring(0, 100) + '...' : '(empty)'}`)

    // Use doubao's internal API: POST /im/conversation/batch_del_user_conv
    for (let i = 0; i < doubaoIds.length; i++) {
      const doubaoId = doubaoIds[i]
      try {
        mainWindow.webContents.send('doubao:sync-delete-progress', {
          current: i + 1,
          total: doubaoIds.length,
          currentId: doubaoId
        })

        L.clog("ipc", `[sync-delete] Calling delete API for conversation: ${doubaoId}`)

        const result = await doubaoView.webContents.executeJavaScript(`
          new Promise(async (resolve) => {
            try {
              const seqId = crypto.randomUUID ? crypto.randomUUID() :
                'xxxxxxxx-xxxx-4xxx-yxxx-xxxxxxxxxxxx'.replace(/[xy]/g, c => {
                  const r = Math.random() * 16 | 0;
                  return (c === 'x' ? r : (r & 0x3 | 0x8)).toString(16);
                });

              const url = '/im/conversation/batch_del_user_conv' + decodeURIComponent('${encodeURIComponent(queryStr)}');

              const body = JSON.stringify({
                cmd: 4171,
                uplink_body: {
                  batch_delete_user_conversation_uplink_body: {
                    conversation_id: ['${doubaoId}'],
                    delete_all: false,
                    conversation_type: 3
                  }
                },
                sequence_id: seqId,
                channel: 2,
                version: '1'
              });

              const resp = await fetch(url, {
                method: 'POST',
                headers: {
                  'Accept': 'application/json, text/plain, */*',
                  'Content-Type': 'application/json; encoding=utf-8',
                  'Agw-Js-Conv': 'str'
                },
                body: body
              });
              const text = await resp.text();
              try {
                const data = JSON.parse(text);
                resolve({
                  success: data.status_code === 0,
                  status: resp.status,
                  statusCode: data.status_code,
                  statusDesc: data.status_desc,
                  result: data.downlink_body?.batch_delete_user_conversation_downlink_body?.result,
                  url: url.substring(0, 200)
                });
              } catch(e) {
                resolve({ success: false, status: resp.status, error: 'parse_error', responseText: text.substring(0, 500), url: url.substring(0, 200) });
              }
            } catch(e) {
              resolve({ success: false, error: 'fetch_error', message: e.message });
            }
          })
        `)

        L.clog("ipc", `[sync-delete] API result for ${doubaoId}:`, JSON.stringify(result))

        if (result.success) {
          successCount++
          L.clog("ipc", `[sync-delete] Successfully deleted ${doubaoId}`)
        } else {
          L.clog("ipc", `[sync-delete] API failed for ${doubaoId}: status=${result.status} statusCode=${result.statusCode} desc=${result.statusDesc}`)
          failedIds.push(doubaoId)
        }
      } catch (err: any) {
        L.errorWithStack("ipc", `[sync-delete] Error deleting ${doubaoId}`, err, 'SYNC_DELETE_ERROR')
        failedIds.push(doubaoId)
      }
    }

    return ok({ successCount, failedIds })
  })

  // ─── Vendor-agnostic sync-delete (multi-platform) ───────
  ipcMain.handle('vendor:sync-delete', async (_e, vendorName: string, vendorIds: string[]) => {
    const engine = getEngine(vendorName)
    if (!engine) return fail('UNKNOWN_VENDOR', `Unknown vendor: ${vendorName}`)

    const getOrCreateVendorView = (global as any).__getOrCreateVendorView as ((name: string) => BrowserView | null) | undefined
    const view = getOrCreateVendorView ? getOrCreateVendorView(vendorName) : null
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (!view || !mainWindow) return fail('VIEW_NOT_READY', `${engine.displayName} view not ready`)

    const sdStart = Date.now()
    L.scenarioStart('vendor-sync-delete', { scenarioName: 'sync-delete vendor conversations', runId: L.cryptoRandomTrace() })
    L.scenarioStep('ipc', 'vendor.syncDelete.extract', { vendor: vendorName, count: vendorIds.length })

    let successCount = 0
    const failedIds: string[] = []

    // Extract query params using engine-specific script
    let queryStr: string
    try {
      queryStr = await view.webContents.executeJavaScript(engine.getExtractQueryParamsScript())
    } catch (err: any) {
      L.scenarioStepEnd('ipc', 'vendor.syncDelete.extract', 'failed', Date.now() - sdStart)
      L.scenarioError('ipc', 'vendor.syncDelete.extract', err, 'SYNC_DELETE_EXTRACT_ERROR')
      L.scenarioEnd('ipc', { totalSteps: 1, passed: 0, failed: 1, durationMs: Date.now() - sdStart, failedSteps: ['vendor.syncDelete.extract'] })
      return fail('EXTRACT_ERROR', err?.message ?? String(err))
    }
    L.scenarioStepEnd('ipc', 'vendor.syncDelete.extract', 'success', Date.now() - sdStart)
    L.clog("ipc", `[vendor:sync-delete][${vendorName}] Extracted query params: ${queryStr ? queryStr.substring(0, 100) + '...' : '(empty)'}`)

    for (let i = 0; i < vendorIds.length; i++) {
      const vid = vendorIds[i]
      // Skip fake/local-only IDs that were never on the vendor's platform
      if (vid.startsWith('page_') || vid.startsWith('local_')) {
        successCount++
        continue
      }
      const stepStart = Date.now()
      L.scenarioStep('ipc', 'vendor.syncDelete.call', { vendor: vendorName, vid, attempt: i + 1, max_attempts: 1 })
      try {
        mainWindow.webContents.send('vendor:sync-delete-progress', {
          vendor: vendorName,
          current: i + 1,
          total: vendorIds.length,
          currentId: vid
        })

        const req = engine.buildDeleteRequest([vid], queryStr, '')
        L.clog("ipc", `[vendor:sync-delete][${vendorName}] Calling delete API for: ${vid}, url=${req.url}, method=${req.method}`)

        // For ChatGPT, we need to fetch the access token first (in main world where cookies work)
        // For DeepSeek, we need to get the token from localStorage (in main world)
        let authToken = ''
        if (vendorName === 'gpt') {
          try {
            const tokenResult = await view.webContents.executeJavaScript(`
              new Promise(async (resolve) => {
                try {
                  const resp = await fetch('https://chatgpt.com/api/auth/session', { credentials: 'include' });
                  if (resp.ok) {
                    const data = await resp.json();
                    resolve(data.accessToken || '');
                  } else {
                    resolve('');
                  }
                } catch(e) {
                  resolve('');
                }
              })
            `)
            authToken = tokenResult || ''
            L.clog("ipc", `[vendor:sync-delete][gpt] Auth token fetched, length: ${authToken.length}`)
          } catch (e) {
            L.clog("ipc", `[vendor:sync-delete][gpt] Failed to fetch auth token:`, e)
          }
        } else if (vendorName === 'deepseek') {
          try {
            const tokenResult = await view.webContents.executeJavaScript(`
              (() => {
                // DeepSeek stores token as JSON: {"value": "...", "__version": "0"}
                const raw = localStorage.getItem('userToken');
                if (raw) {
                  try {
                    const parsed = JSON.parse(raw);
                    if (parsed && parsed.value) return parsed.value;
                  } catch(e) {}
                }
                // Fallback: check other keys
                const keys = ['ds_session_token', 'token', 'access_token', 'auth_token', 'settingsJwt'];
                for (const key of keys) {
                  const val = localStorage.getItem(key);
                  if (val && val.length > 20) {
                    return val.startsWith('Bearer ') ? val.substring(7) : val;
                  }
                }
                // Check all keys for JWT tokens
                for (const key of Object.keys(localStorage)) {
                  const val = localStorage.getItem(key);
                  if (val && val.startsWith('eyJ') && val.length > 50) return val;
                }
                return '';
              })()
            `)
            authToken = tokenResult || ''
            L.clog("ipc", `[vendor:sync-delete][deepseek] Auth token fetched, length: ${authToken.length}`)
          } catch (e) {
            L.clog("ipc", `[vendor:sync-delete][deepseek] Failed to fetch auth token:`, e)
          }
        }

        // Build headers with auth token if available
        const headers = { ...req.headers }
        if (authToken) {
          headers['Authorization'] = `Bearer ${authToken}`
        }

        // Execute the fetch inside the BrowserView context (to use the platform's cookies/session)
        const fetchOpts = {
          method: req.method,
          headers: headers,
          credentials: 'include'
        }
        // Only include body for non-GET/DELETE requests or when body is non-empty
        const hasBody = req.body && req.body.length > 0
        if (hasBody) {
          (fetchOpts as any).body = req.body
        }
        const result = await view.webContents.executeJavaScript(`
          new Promise(async (resolve) => {
            try {
              const resp = await fetch(${JSON.stringify(req.url)}, ${JSON.stringify(fetchOpts)});
              const text = await resp.text();
              L.clog("ipc", '[vendor:sync-delete] Response for ${vid}: status=' + resp.status + ' body=' + text.substring(0, 200));
              try {
                const data = JSON.parse(text);
                resolve({ success: true, status: resp.status, data });
              } catch(e) {
                resolve({ success: false, status: resp.status, error: 'parse_error', responseText: text.substring(0, 500) });
              }
            } catch(e) {
              resolve({ success: false, error: 'fetch_error', message: e.message });
            }
          })
        `)

        const parsed = engine.parseDeleteResponse(result.data || result)
        // Also treat 2xx HTTP status as success (some APIs return empty body on success)
        const isSuccess = parsed.success || (result.status >= 200 && result.status < 300)
        if (isSuccess) {
          successCount++
          L.scenarioStepEnd('ipc', 'vendor.syncDelete.call', 'success', Date.now() - stepStart)
          L.clog("ipc", `[vendor:sync-delete][${vendorName}] Successfully deleted ${vid}, response:`, JSON.stringify(result).substring(0, 200))
        } else {
          L.scenarioStepEnd('ipc', 'vendor.syncDelete.call', 'failed', Date.now() - stepStart)
          L.clog("ipc", `[vendor:sync-delete][${vendorName}] API failed for ${vid}:`, JSON.stringify(result))
          failedIds.push(vid)
        }
      } catch (err: any) {
        L.scenarioStepEnd('ipc', 'vendor.syncDelete.call', 'failed', Date.now() - stepStart)
        L.errorWithStack("ipc", `[vendor:sync-delete][${vendorName}] Error deleting ${vid}`, err, 'VENDOR_SYNC_DELETE_ERROR')
        failedIds.push(vid)
      }
    }

    // After successful sync-delete, refresh the vendor's sidebar by navigating to home page
    // This ensures the UI reflects the actual server state
    if (successCount > 0 && (vendorName === 'gpt' || vendorName === 'deepseek' || vendorName === 'yuanbao')) {
      try {
        L.clog("ipc", `[vendor:sync-delete][${vendorName}] Refreshing sidebar after delete`)
        if (vendorName === 'yuanbao') {
          // Yuanbao's Next.js SPA caches sidebar data, so loadURL with cache-busting
          // doesn't reliably refresh it. Instead, directly remove deleted items from DOM
          // for immediate visual feedback, then reload for full state consistency.
          for (const vid of vendorIds) {
            if (vid.startsWith('page_') || vid.startsWith('local_')) continue
            try {
              await view.webContents.executeJavaScript(`
                (() => {
                  // Remove the deleted conversation from sidebar DOM
                  const els = document.querySelectorAll('[data-item-id="' + ${JSON.stringify(vid)} + '"]');
                  els.forEach(el => { const li = el.closest('.yb-recent-conv-list__item') || el.parentElement; if (li) li.remove(); else el.remove(); });
                  // Also remove by matching href containing the conversation ID
                  const links = document.querySelectorAll('a[href*="/' + ${JSON.stringify(vid)} + '"]');
                  links.forEach(a => { const li = a.closest('.yb-recent-conv-list__item') || a.parentElement; if (li) li.remove(); else a.remove(); });
                  return els.length + links.length;
                })()
              `)
            } catch (e) {
              L.clog("ipc", `[vendor:sync-delete][yuanbao] Failed to remove DOM for ${vid}:`, e)
            }
          }
          // Reload the page for full state consistency
          const refreshUrl = `${engine.homeUrl}?_t=${Date.now()}`
          view.webContents.loadURL(refreshUrl)
        } else {
          // For other vendors, use the standard cache-busting approach
          const refreshUrl = `${engine.homeUrl}${engine.homeUrl.includes('?') ? '&' : '?'}_t=${Date.now()}`
          view.webContents.loadURL(refreshUrl)
        }
      } catch (e) {
        L.clog("ipc", `[vendor:sync-delete][${vendorName}] Failed to refresh sidebar:`, e)
      }
    }

    L.scenarioEnd('ipc', {
      totalSteps: vendorIds.length,
      passed: successCount,
      failed: failedIds.length,
      durationMs: Date.now() - sdStart,
      failedSteps: failedIds.map((id) => `vendor.syncDelete.${id}`),
    })
    return ok({ successCount, failedIds })
  })

  // ─── Vendor info ────────────────────────────────────────
  ipcMain.handle('vendor:list', async () => {
    return ok(getAllVendorInfo())
  })

  ipcMain.handle('vendor:set-enabled', async (_e, vendorName: string, enabled: boolean) => {
    try {
      setSetting(`vendor_enabled_${vendorName}`, enabled ? 'true' : 'false')
      return ok({ vendorName, enabled })
    } catch (err: any) {
      return fail('SETTINGS_ERROR', err.message)
    }
  })

  // TODO-036: the renderer reads this to distinguish loading / ready / failed.
  ipcMain.handle('vendor:view-state', async (_e, vendorName: string) => {
    return vendorViewStates.snapshot(vendorName)
  })

  ipcMain.handle('vendor:show-view', async (_e, vendorName: string, show: boolean) => {
    const getOrCreateVendorView = (global as any).__getOrCreateVendorView as ((name: string) => BrowserView | null) | undefined
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (!mainWindow) return fail('VIEW_NOT_READY', 'Main window not ready')

    if (show) {
      // Lazy-create if needed
      let view = getOrCreateVendorView ? getOrCreateVendorView(vendorName) : null
      if (!view) return fail('VIEW_NOT_READY', `Cannot create view for ${vendorName}`)
      if (view.webContents.isDestroyed()) {
        ;(global as any).__vendorViews?.delete(vendorName)
        view = getOrCreateVendorView ? getOrCreateVendorView(vendorName) : null
        if (!view) return fail('VIEW_NOT_READY', `Cannot recreate view for ${vendorName}`)
      }

      const readiness = await ensureVendorViewReady(vendorName, view)
      if (!readiness.ready) return fail('VIEW_LOAD_FAILED', readiness.message || 'View load failed')

      const sidebarWidth = 180
      const [width, height] = mainWindow.getContentSize()
      view.setBounds({ x: sidebarWidth, y: 48, width: width - sidebarWidth, height: height - 48 })
      mainWindow.addBrowserView(view)
      mainWindow.setTopBrowserView(view)
      L.clog("ipc", `[ipc] vendor:show-view ${vendorName} show=true, url=${view.webContents.getURL()}`)
      if (vendorName === 'doubao') void retryPendingDoubaoGroupSync()
    } else {
      const vendorViews = (global as any).__vendorViews as Map<string, BrowserView> | undefined
      const view = vendorViews?.get(vendorName)
      if (view) mainWindow.removeBrowserView(view)
      L.clog("ipc", `[ipc] vendor:show-view ${vendorName} show=false`)
    }
    return ok(null)
  })

  // Switch active vendor: hide all others, show target (lazy-create)
  ipcMain.handle('vendor:switch', async (_e, vendorName: string) => {
    const getOrCreateVendorView = (global as any).__getOrCreateVendorView as ((name: string) => BrowserView | null) | undefined
    const vendorViews = (global as any).__vendorViews as Map<string, BrowserView> | undefined
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (!mainWindow) return fail('VIEW_NOT_READY', 'Main window not ready')

    const swStart = Date.now()
    L.scenarioStart('vendor-switch', { scenarioName: 'switch active vendor', runId: L.cryptoRandomTrace() })
    L.scenarioStep('ipc', 'vendor.switch.entry', { vendor: vendorName })

    try {
      L.clog("ipc", `[ipc] vendor:switch to ${vendorName}`)

      // Remove all vendor views from window first
      if (vendorViews) {
        for (const [name, view] of vendorViews) {
          try {
            mainWindow.removeBrowserView(view)
          } catch (err) {
            L.clogWarn("ipc", `[ipc] vendor:switch removeBrowserView failed for ${name}:`, err)
          }
        }
      }

      // Create/show the target vendor view
      let view = getOrCreateVendorView ? getOrCreateVendorView(vendorName) : null
      if (!view) {
        L.scenarioEnd('ipc', { totalSteps: 1, passed: 0, failed: 1, durationMs: Date.now() - swStart, failedSteps: ['vendor.switch.entry'] })
        return fail('VIEW_NOT_READY', `Cannot create view for ${vendorName}`)
      }

      // If the cached view's webContents died, drop it and recreate from scratch
      if (view.webContents.isDestroyed()) {
        L.clogError("ipc", `[ipc] vendor:switch target ${vendorName} webContents DESTROYED, recreating`)
        vendorViews?.delete(vendorName)
        view = getOrCreateVendorView ? getOrCreateVendorView(vendorName) : null
        if (!view || view.webContents.isDestroyed()) {
          L.scenarioEnd('ipc', { totalSteps: 1, passed: 0, failed: 1, durationMs: Date.now() - swStart, failedSteps: ['vendor.switch.entry'] })
          return fail('VIEW_NOT_READY', `View for ${vendorName} is destroyed and cannot be recreated`)
        }
      }

      // TODO-036: `isDestroyed()` alone is not readiness — a cached view whose
      // home-page load failed must be retried once here, and a second failure
      // must be reported instead of silently showing a broken page.
      const readiness = await ensureVendorViewReady(vendorName, view)
      if (!readiness.ready) {
        L.scenarioEnd('ipc', { totalSteps: 1, passed: 0, failed: 1, durationMs: Date.now() - swStart, failedSteps: ['vendor.switch.entry'] })
        return fail('VIEW_LOAD_FAILED', readiness.message || 'View load failed')
      }

      const sidebarWidth = 180
      const [width, height] = mainWindow.getContentSize()
      view.setBounds({ x: sidebarWidth, y: 48, width: width - sidebarWidth, height: height - 48 })
      mainWindow.addBrowserView(view)
      mainWindow.setTopBrowserView(view)
      L.clog("ipc", `[ipc] vendor:switch added ${vendorName}, url=${view.webContents.getURL()}, destroyed=${view.webContents.isDestroyed()}, attached=${mainWindow.getBrowserViews().length}`)
      if (vendorName === 'doubao') void retryPendingDoubaoGroupSync()

      // Save as active vendor
      setSetting('active_vendor', vendorName)

      L.scenarioStepEnd('ipc', 'vendor.switch.entry', 'success', Date.now() - swStart)
      L.scenarioEnd('ipc', { totalSteps: 1, passed: 1, failed: 0, durationMs: Date.now() - swStart, failedSteps: [] })
      return ok(null)
    } catch (err: any) {
      L.scenarioError('ipc', 'vendor.switch.entry', err, 'SWITCH_ERROR')
      L.scenarioEnd('ipc', { totalSteps: 1, passed: 0, failed: 1, durationMs: Date.now() - swStart, failedSteps: ['vendor.switch.entry'] })
      L.clogError("ipc", `[ipc] vendor:switch FAILED for ${vendorName}:`, err)
      return fail('SWITCH_ERROR', err?.message ?? String(err))
    }
  })

  // Diagnostic: inspect current Doubao page DOM structure
  ipcMain.handle('doubao:diagnose-dom', async () => {
    const doubaoView = (global as any).__doubaoView as BrowserView | null
    if (!doubaoView) return { error: 'no view' }
    try {
      return await doubaoView.webContents.executeJavaScript(`
        (() => {
          var url = window.location.href;
          var listItems = document.querySelector('.list_items');
          var listItemsInfo = null;
          if (listItems) {
            var children = listItems.children;
            var childInfo = [];
            for (var i = 0; i < Math.min(children.length, 20); i++) {
              var c = children[i];
              childInfo.push({
                tag: c.tagName,
                className: (c.className || '').slice(0, 200),
                textLen: (c.textContent || '').trim().length,
                textPreview: (c.textContent || '').trim().slice(0, 80),
                hasIndicator: c.innerHTML.indexOf('v_list_top_indicator') !== -1 || c.innerHTML.indexOf('v_list_bottom_indicator') !== -1,
                hasCopyTelemetry: !!c.querySelector('[data-copy-telemetry]'),
                childCount: c.children.length
              });
            }
            listItemsInfo = { childCount: children.length, children: childInfo };
          }
          // Find scrollable containers
          var scrollables = [];
          var allDivs = document.querySelectorAll('div');
          for (var si = 0; si < allDivs.length; si++) {
            var d = allDivs[si];
            var st = window.getComputedStyle(d);
            if (d.scrollHeight > d.clientHeight + 50 &&
                (st.overflowY === 'auto' || st.overflowY === 'scroll' || st.overflowY === 'overlay') &&
                d.clientHeight > 200) {
              scrollables.push({
                className: (d.className || '').slice(0, 100),
                scrollHeight: d.scrollHeight,
                clientHeight: d.clientHeight,
                hasListItems: !!d.querySelector('.list_items'),
                hasChatLinks: d.querySelectorAll('a[href*="/chat/"]').length
              });
            }
          }
          // Check for other message container selectors
          var alternativeSelectors = [
            '.message-list', '.chat-messages', '[class*="message"]',
            '[class*="chat-content"]', '[class*="conversation"]',
            '[data-testid]', '.virtual-list', '[class*="virtual"]'
          ];
          var altResults = {};
          for (var ai = 0; ai < alternativeSelectors.length; ai++) {
            var sel = alternativeSelectors[ai];
            var els = document.querySelectorAll(sel);
            if (els.length > 0) altResults[sel] = els.length;
          }
          return {
            url: url,
            listItems: listItemsInfo,
            scrollables: scrollables,
            alternativeSelectors: altResults,
            bodyChildCount: document.body.children.length,
            title: document.title
          };
        })()
      `)
    } catch (e) {
      return { error: String(e) }
    }
  })

  // Probe doubao DOM to discover hover menu structure for a conversation
  ipcMain.handle('doubao:probe-delete-menu', async (_e, doubaoId: string) => {
    const doubaoView = (global as any).__doubaoView as BrowserView | null
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (!doubaoView || !mainWindow) return fail('VIEW_NOT_READY', 'Doubao view not ready')

    // Temporarily show if hidden
    const currentBounds = doubaoView.getBounds()
    const isHidden = currentBounds.width === 0 || currentBounds.height === 0
    if (isHidden) {
      const winBounds = mainWindow.getContentBounds()
      doubaoView.setBounds({ x: 0, y: 48, width: winBounds.width, height: winBounds.height - 48 })
      await new Promise((r) => setTimeout(r, 500))
    }

    try {
      const result = await doubaoView.webContents.executeJavaScript(`
        (async () => {
          const link = document.querySelector('a[href*="/chat/${doubaoId}"]');
          if (!link) return { error: 'link_not_found' };

          const linkInfo = {
            id: link.id,
            href: link.href,
            className: link.className,
            rect: link.getBoundingClientRect(),
            innerHTML_length: link.innerHTML.length
          };

          // Hover
          link.scrollIntoView({ block: 'center', behavior: 'instant' });
          await new Promise(r => setTimeout(r, 200));
          const rect = link.getBoundingClientRect();
          const hoverEvents = ['pointerenter', 'pointerover', 'mouseenter', 'mouseover', 'pointermove', 'mousemove'];
          for (const evt of hoverEvents) {
            link.dispatchEvent(new PointerEvent(evt, {
              bubbles: true, cancelable: true,
              clientX: rect.left + rect.width / 2, clientY: rect.top + rect.height / 2,
              pointerId: 1, pointerType: 'mouse'
            }));
          }
          await new Promise(r => setTimeout(r, 800));

          // Capture what appeared after hover
          let searchRoot = link;
          for (let p = 0; p < 4; p++) {
            if (searchRoot.parentElement) searchRoot = searchRoot.parentElement;
          }

          const allClickables = searchRoot.querySelectorAll('button, [role="button"], svg, [class*="action"], [class*="more"], [class*="extra"], [class*="menu"]');
          const clickableInfo = Array.from(allClickables).map(el => ({
            tag: el.tagName,
            text: (el.textContent || '').trim().substring(0, 50),
            className: (el.className || '').substring(0, 100),
            ariaLabel: el.getAttribute('aria-label'),
            title: el.getAttribute('title'),
            rect: el.getBoundingClientRect(),
            hasSvg: el.querySelector('svg') !== null,
            childCount: el.children.length
          }));

          // Try clicking the first small icon button to see what menu appears
          let menuInfo = null;
          for (const btn of allClickables) {
            const btnRect = btn.getBoundingClientRect();
            if (btnRect.width > 0 && btnRect.width < 50 && btn.querySelector('svg')) {
              btn.click();
              await new Promise(r => setTimeout(r, 500));

              // Capture any popup/menu that appeared
              const popups = document.querySelectorAll('[role="menu"], [role="listbox"], [class*="menu"], [class*="popup"], [class*="popover"], [class*="dropdown"], [class*="overlay"], [class*="portal"]');
              menuInfo = Array.from(popups).map(popup => ({
                tag: popup.tagName,
                className: (popup.className || '').substring(0, 200),
                role: popup.getAttribute('role'),
                items: Array.from(popup.querySelectorAll('*')).filter(el => el.textContent && el.children.length === 0).map(el => ({
                  tag: el.tagName,
                  text: (el.textContent || '').trim().substring(0, 50),
                  className: (el.className || '').substring(0, 100)
                })).filter(x => x.text.length > 0).slice(0, 20)
              }));

              // Dismiss by pressing Escape
              document.dispatchEvent(new KeyboardEvent('keydown', { key: 'Escape', bubbles: true }));
              await new Promise(r => setTimeout(r, 300));
              break;
            }
          }

          // Clean up hover
          link.dispatchEvent(new MouseEvent('mouseleave', { bubbles: true }));

          return { linkInfo, clickableInfo, menuInfo };
        })()
      `)

      L.clog("ipc", '[probe-delete] Result:', JSON.stringify(result, null, 2))
      return ok(result)
    } catch (err: any) {
      return fail('PROBE_ERROR', err.message)
    } finally {
      if (isHidden) doubaoView.setBounds(currentBounds)
    }
  })

  // ─── DOM Debug: Inspect vendor page structure ────────

  // Open main window DevTools (useful for production builds where Cmd+Opt+I is disabled)
  ipcMain.handle('debug:open-devtools', async () => {
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.openDevTools({ mode: 'detach' })
      return ok({ opened: true })
    }
    return fail('NO_WINDOW', 'Main window not available')
  })

  // Open vendor BrowserView DevTools (to see preload console.logs)
  ipcMain.handle('debug:open-vendor-devtools', async (_e, vendorName: string) => {
    const vendorViews = (global as any).__vendorViews as Map<string, BrowserView> | undefined
    const view = vendorViews?.get(vendorName)
    if (view && !view.webContents.isDestroyed()) {
      view.webContents.openDevTools({ mode: 'detach' })
      return ok({ opened: true, vendor: vendorName })
    }
    return fail('VIEW_NOT_READY', `No view for ${vendorName}`)
  })

  /**
   * Load a vendor page and dump its DOM structure for analysis.
   * Useful for developing new vendor engines without Playwright.
   */
  ipcMain.handle('debug:inspect-vendor-dom', async (_e, vendorName: string, pagePath?: string) => {
    const engine = getEngine(vendorName)
    if (!engine) return fail('UNKNOWN_VENDOR', `Unknown vendor: ${vendorName}`)

    const getOrCreateVendorView = (global as any).__getOrCreateVendorView as ((name: string) => BrowserView | null) | undefined
    const view = getOrCreateVendorView ? getOrCreateVendorView(vendorName) : null
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (!view || !mainWindow) return fail('VIEW_NOT_READY', `${engine.displayName} view not ready`)

    try {
      // Show the view so it renders
      const sidebarWidth = 180
      const [width, height] = mainWindow.getContentSize()
      view.setBounds({ x: sidebarWidth, y: 48, width: width - sidebarWidth, height: height - 48 })
      if (!mainWindow.getBrowserViews().includes(view)) {
        mainWindow.addBrowserView(view)
      }

      // Navigate to target page
      const targetUrl = pagePath ? engine.getChatPageUrl(pagePath) : engine.homeUrl
      L.clog("ipc", `[debug:dom] Navigating to ${targetUrl}`)
      await view.webContents.loadURL(targetUrl)
      await new Promise((r) => setTimeout(r, 5000))

      // Dump the DOM structure
      const domInfo = await view.webContents.executeJavaScript(`
        (() => {
          const result = {
            url: window.location.href,
            title: document.title,
            bodyClasses: document.body ? document.body.className : '',

            // All links with /chat/ pattern (sidebar conversations)
            chatLinks: Array.from(document.querySelectorAll('a[href*="/chat/"]')).map(a => ({
              href: a.getAttribute('href'),
              text: (a.textContent || '').trim().substring(0, 80),
              className: (a.className || '').toString().substring(0, 100),
              parentTag: a.parentElement ? a.parentElement.tagName : '',
              parentClass: a.parentElement ? (a.parentElement.className || '').toString().substring(0, 100) : ''
            })).slice(0, 30),

            // All links anywhere (to discover navigation patterns)
            allNavLinks: Array.from(document.querySelectorAll('a')).filter(a => {
              const href = a.getAttribute('href') || '';
              return href && !href.startsWith('http') && !href.startsWith('#');
            }).map(a => ({
              href: a.getAttribute('href'),
              text: (a.textContent || '').trim().substring(0, 60)
            })).slice(0, 40),

            // Sidebar/NAV elements
            sidebarElements: Array.from(document.querySelectorAll(
              'nav, aside, [class*="sidebar"], [class*="nav"], [class*="drawer"], [class*="menu"]'
            )).map(el => ({
              tag: el.tagName,
              className: (el.className || '').toString().substring(0, 80),
              rect: el.getBoundingClientRect(),
              chatLinkCount: el.querySelectorAll('a[href*="/chat/"]').length,
              childTags: Array.from(el.children).slice(0, 5).map(c => c.tagName + (c.className ? '.' + (c.className || '').toString().substring(0, 30) : ''))
            })),

            // Main content area
            mainContent: Array.from(document.querySelectorAll(
              'main, [role="main"], [class*="content"], [class*="layout"]'
            )).map(el => ({
              tag: el.tagName,
              className: (el.className || '').toString().substring(0, 80),
              rect: el.getBoundingClientRect(),
              childCount: el.children.length
            })),

            // Message-like elements (to understand chat structure)
            messageLike: Array.from(document.querySelectorAll(
              '[class*="message"], [class*="chat-item"], [class*="bubble"], ' +
              '[class*="speech"], [class*="turn"], [class*="dialogue"], ' +
              '[class*="conversation"]'
            )).map(el => ({
              tag: el.tagName,
              className: (el.className || '').toString().substring(0, 120),
              textPreview: (el.textContent || '').trim().substring(0, 80),
              rect: { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) }
            })).slice(0, 20),

            // All elements with 'chat' in class name
            chatClassed: Array.from(document.querySelectorAll('[class*="chat"]')).map(el => ({
              tag: el.tagName,
              className: (el.className || '').toString().substring(0, 80)
            })).slice(0, 20)
          };
          return result;
        })()
      `)

      // Save to file for analysis
      const outFile = join(app.getPath('temp'), `douxia-dom-${vendorName}-${Date.now()}.json`)
      writeFileSync(outFile, JSON.stringify(domInfo, null, 2), 'utf-8')
      L.clog("ipc", `[debug:dom] Saved DOM dump to ${outFile}`)

      return ok({ savedTo: outFile, summary: {
        chatLinks: domInfo.chatLinks.length,
        allNavLinks: domInfo.allNavLinks.length,
        messageElements: domInfo.messageLike.length,
        chatClassedElements: domInfo.chatClassed.length
      }, domInfo })
    } catch (err: any) {
      return fail('DEBUG_ERROR', err.message)
    }
  })

  // Deep probe: specifically for conversation list items and message structure
  ipcMain.handle('debug:deep-probe-vendor', async (_e, vendorName: string) => {
    const engine = getEngine(vendorName)
    if (!engine) return fail('UNKNOWN_VENDOR', `Unknown vendor: ${vendorName}`)

    const getOrCreateVendorView = (global as any).__getOrCreateVendorView as ((name: string) => BrowserView | null) | undefined
    const view = getOrCreateVendorView ? getOrCreateVendorView(vendorName) : null
    if (!view) return fail('VIEW_NOT_READY', `${engine.displayName} view not ready`)

    try {
      const probeResult = await view.webContents.executeJavaScript(`
        (() => {
          const result: any = {};

          // 1. Specifically probe the conversation list
          const convList = document.querySelector('.yb-tencent-yuanbao-list');
          if (convList) {
            result.conversationList = {
              tag: convList.tagName,
              className: (convList.className || '').toString(),
              childCount: convList.children.length,
              innerHTML_preview: convList.innerHTML.substring(0, 3000)
            };

            // Look at each child
            result.conversationItems = Array.from(convList.children).map((child, i) => {
              const el = child as HTMLElement;
              const info: any = {
                index: i,
                tag: el.tagName,
                className: (el.className || '').toString().substring(0, 150),
                text: (el.textContent || '').trim().substring(0, 100),
                childCount: el.children.length,
                rect: { w: Math.round(el.getBoundingClientRect().width), h: Math.round(el.getBoundingClientRect().height) },
              };

              // Find any links inside
              const links = el.querySelectorAll('a');
              info.linkCount = links.length;
              if (links.length > 0) {
                info.links = Array.from(links).slice(0, 5).map(a => ({
                  href: a.getAttribute('href'),
                  text: (a.textContent || '').trim().substring(0, 60)
                }));
              }

              // Find React fiber key
              const fiberKey = Object.keys(el).find(k => k.startsWith('__reactFiber') || k.startsWith('__reactInternalInstance'));
              if (fiberKey) {
                info.hasFiber = true;
                try {
                  let fiber = (el as any)[fiberKey];
                  for (let d = 0; d < 20 && fiber; d++) {
                    if (fiber.memoizedProps) {
                      const props = fiber.memoizedProps;
                      // Look for conversation data
                      const dataKeys = Object.keys(props).filter(k =>
                        typeof props[k] !== 'function' &&
                        !k.startsWith('on') &&
                        !k.startsWith('_') &&
                        k !== 'children'
                      );
                      info.fiberProps = {};
                      for (const k of dataKeys.slice(0, 15)) {
                        const v = props[k];
                        if (typeof v === 'string' || typeof v === 'number' || typeof v === 'boolean') {
                          info.fiberProps[k] = String(v).substring(0, 200);
                        } else if (v && typeof v === 'object' && !Array.isArray(v)) {
                          info.fiberProps[k] = Object.keys(v).slice(0, 10).join(', ');
                        } else if (Array.isArray(v)) {
                          info.fiberProps[k] = 'Array[' + v.length + ']';
                        }
                      }
                      break;
                    }
                    fiber = fiber.return;
                  }
                } catch(e) {
                  info.fiberError = e.message;
                }
              }

              return info;
            });
          } else {
            result.conversationList = null;
            // Try to find it by broader search
            const listCandidates = document.querySelectorAll('[class*="list"], [class*="conversation"], [class*="history"]');
            result.listCandidates = Array.from(listCandidates).slice(0, 10).map(el => ({
              tag: el.tagName,
              className: (el.className || '').toString().substring(0, 100),
              childCount: el.children.length,
              textSample: (el.textContent || '').trim().substring(0, 60)
            }));
          }

          // 2. Probe message elements inside an open conversation
          const messageArea = document.querySelector('.agent-dialogue__content--common__content');
          if (messageArea) {
            result.messageArea = {
              tag: messageArea.tagName,
              className: (messageArea.className || '').toString().substring(0, 150),
              childCount: messageArea.children.length,
              innerHTML_preview: messageArea.innerHTML.substring(0, 5000)
            };

            // Look for individual messages
            const msgSelectors = [
              '[class*="message"]', '[class*="msg"]', '[class*="item"]',
              '[class*="turn"]', '[class*="row"]', '[class*="bubble"]',
              '[class*="speech"]', '[class*="dialogue"]', '[class*="chat"]',
              '[class*="human"]', '[class*="ai"]', '[class*="bot"]',
              '[class*="user"]', '[class*="assistant"]', '[class*="answer"]',
              '[class*="question"]'
            ];
            result.messageElements = {};
            for (const sel of msgSelectors) {
              const els = messageArea.querySelectorAll(sel);
              if (els.length > 0) {
                result.messageElements[sel] = Array.from(els).slice(0, 5).map(el => ({
                  tag: el.tagName,
                  className: (el.className || '').toString().substring(0, 120),
                  textPreview: (el.textContent || '').trim().substring(0, 80),
                  roleHint: (el as HTMLElement).getAttribute('data-role') || (el as HTMLElement).getAttribute('role') || ''
                }));
              }
            }

            // Get ALL direct children and grandchildren with class names
            result.messageAreaChildren = Array.from(messageArea.children).map((child, i) => {
              const el = child as HTMLElement;
              return {
                index: i,
                tag: el.tagName,
                className: (el.className || '').toString().substring(0, 120),
                textPreview: (el.textContent || '').trim().substring(0, 60),
                childCount: el.children.length
              };
            });
          } else {
            result.messageArea = null;
          }

          // 3. Current URL and conversation ID
          result.currentUrl = window.location.href;
          result.documentTitle = document.title;

          return result;
        })()
      `)

      // Save to file
      const outFile = join(app.getPath('temp'), `douxia-deep-probe-${vendorName}-${Date.now()}.json`)
      writeFileSync(outFile, JSON.stringify(probeResult, null, 2), 'utf-8')
      L.clog("ipc", `[debug:deep-probe] Saved to ${outFile}`)

      return ok({ savedTo: outFile, probeResult })
    } catch (err: any) {
      return fail('DEBUG_ERROR', err.message)
    }
  })

  // ─── Capture ──────────────────────────────────────

  // TODO-001: session cookies for attachment downloads. Both helpers return a
  // LAZY resolver so a capture with nothing to import never touches the cookie
  // jar (auto-capture runs every 5s).
  function cookieHeaderForWebContents(
    wc: Electron.WebContents
  ): () => Promise<string | undefined> {
    return async () => {
      try {
        if (wc.isDestroyed()) return undefined
        const url = wc.getURL()
        if (!url) return undefined
        const cookies = await wc.session.cookies.get({ url })
        return cookies.length ? cookies.map((c) => `${c.name}=${c.value}`).join('; ') : undefined
      } catch {
        return undefined
      }
    }
  }

  function cookieHeaderForView(view: BrowserView): () => Promise<string | undefined> {
    return cookieHeaderForWebContents(view.webContents)
  }

  // TODO-001: serialize capture persistence. materializeAttachments awaits
  // network downloads; without a queue an older payload could finish AFTER a
  // newer one and overwrite it (upsert is delete-all-then-reinsert), losing
  // messages. Both capture flows run through this single FIFO queue so the
  // upsert order always equals the event arrival order.
  let captureQueue: Promise<unknown> = Promise.resolve()
  function enqueueCapture<T>(fn: () => Promise<T>): Promise<T> {
    const run = captureQueue.then(fn, fn)
    captureQueue = run.then(
      () => undefined,
      () => undefined
    )
    return run
  }

  async function persistAutoCapture(payload: any, sender: Electron.WebContents): Promise<void> {
    if (!payload || !payload.id || !payload.messages || payload.messages.length === 0) return
    const vendor = payload.vendor || 'doubao'
    L.clog("ipc", `[capture] auto-captured[${vendor}]: id=${payload.id}, msgs=${payload.messages.length}, title="${payload.title}"`)

    // TODO-001: import real attachments with the vendor session (link-type
    // candidates are counted and never downloaded; cookies are host-scoped).
    const homeUrl = getEngine(vendor)?.homeUrl
    await materializeAttachments(payload.messages, {
      referer: homeUrl,
      cookieOrigin: homeUrl,
      resolveCookie: cookieHeaderForWebContents(sender)
    })

    const conv = upsertConversation({
      vendor: vendor,
      vendor_id: payload.id,
      doubao_id: vendor === 'doubao' ? payload.id : undefined,
      title: payload.title || '未命名对话',
      source_url: payload.url,
      messages: payload.messages
    })

    // Notify renderer UI
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (mainWindow && !mainWindow.isDestroyed()) {
      mainWindow.webContents.send('capture:new-conversation', conv)
    }
  }

  // Receive auto-captured data from vendor preload DOM scrapers
  ipcMain.on('capture:auto-captured', (_e, payload) => {
    void enqueueCapture(() =>
      persistAutoCapture(payload, _e.sender).catch((err) => {
        L.clogError("ipc", '[capture] auto-capture error:', err)
      })
    )
  })

  // Receive scrape result from manual capture
  ipcMain.on('capture:scrape-result', (_e, result) => {
    // Stored temporarily for the pending manual capture promise
    const resolver = (global as any).__captureResolver
    if (resolver) {
      ;(global as any).__captureResolver = null
      resolver(result)
    }
  })

  // Receive sidebar conversation list
  ipcMain.on('capture:sidebar-result', (_e, result) => {
    const resolver = (global as any).__sidebarResolver
    if (resolver) {
      ;(global as any).__sidebarResolver = null
      // Yuanbao preload returns { items, projectGroups }; others return plain array
      if (Array.isArray(result)) {
        resolver({ items: result, projectGroups: [] })
      } else {
        resolver(result || { items: [], projectGroups: [] })
      }
    }
  })

  // Receive platform group membership ({ name, ids }[]) from a preload scraper
  // (Doubao「项目」folders / Yuanbao "Group") — see requestVendorGroups.
  ipcMain.on('capture:groups-result', (_e, result) => {
    const resolver = (global as any).__groupsResolver
    if (resolver) {
      ;(global as any).__groupsResolver = null
      resolver(result)
    }
  })

  // Debug: log intercepted API calls to help discover doubao's actual API
  ipcMain.on('capture:api-intercepted', (_e, info) => {
    if (info.isList && info.fullData) {
      L.clog("ipc", `[capture] API LIST found: ${info.url} (${info.method}) keys:`, info.dataKeys)
      // Store for import to use
      ;(global as any).__lastApiListData = {
        url: info.url,
        data: info.fullData,
        timestamp: info.timestamp
      }
    } else {
      L.clog("ipc", `[capture] API: ${info.url}`, info.dataKeys || info.type || '')
    }
  })

  // Manual capture — request the active vendor's preload to scrape the DOM.
  // The body lives in manualCaptureFlow so it can run through enqueueCapture.
  async function manualCaptureFlow(): Promise<any> {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) return fail('LICENSE_GATE', gate)
    const vendorViews = (global as any).__vendorViews as Map<string, BrowserView> | undefined
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null

    // Determine which vendor view is currently active
    let activeView: BrowserView | null = null
    let activeVendor = 'doubao'
    if (vendorViews && mainWindow) {
      const visibleViews = mainWindow.getBrowserViews()
      for (const [name, view] of vendorViews) {
        if (visibleViews.includes(view)) {
          activeView = view
          activeVendor = name
          break
        }
      }
    }

    // Fallback to doubao view for backward compat
    if (!activeView) {
      activeView = (global as any).__doubaoView as BrowserView | null
    }
    if (!activeView) return fail('VIEW_NOT_READY', 'No vendor view is active')

    try {
      // Ask preload to scrape and wait for response
      const result = await new Promise<any>((resolve) => {
        ;(global as any).__captureResolver = resolve
        activeView!.webContents.send('capture:do-scrape')
        // Timeout after 5 seconds
        setTimeout(() => {
          if ((global as any).__captureResolver) {
            ;(global as any).__captureResolver = null
            resolve(null)
          }
        }, 5000)
      })

      if (!result || !result.messages || result.messages.length === 0) {
        return fail('NO_MESSAGES', '未能从页面中提取到对话内容。请确保已打开一个对话。')
      }

      // TODO-001: import real attachments with the active vendor's session
      // (cookies host-scoped to the vendor origin).
      await materializeAttachments(result.messages, {
        referer: getEngine(activeVendor)?.homeUrl,
        cookieOrigin: getEngine(activeVendor)?.homeUrl,
        resolveCookie: cookieHeaderForView(activeView)
      })

      const conv = upsertConversation({
        vendor: activeVendor,
        vendor_id: result.id,
        doubao_id: activeVendor === 'doubao' ? result.id : undefined,
        title: result.title,
        source_url: result.url,
        messages: result.messages
      })

      return ok({ ...conv, message_count: result.messages.length })
    } catch (err: any) {
      return fail('CAPTURE_ERROR', err.message)
    }
  }

  // Manual capture shares the FIFO with auto-capture: two capture flows must
  // never interleave their delete+reinsert upserts (TODO-001 ordering).
  ipcMain.handle('capture:manual', () => enqueueCapture(manualCaptureFlow))

  ipcMain.handle('capture:status', async () => {
    const autoEnabled = getSetting('auto_capture') === 'true'
    return ok({ autoEnabled, capturedCount: 0 })
  })

  // Import all conversations from doubao sidebar
  /**
   * Enumerate ALL Doubao conversations via the `recent_conv` list API.
   *
   * Doubao's sidebar is virtualized, so DOM-scraping it in a hidden BrowserView
   * only yields the initially-rendered items (~21). This paginates the same
   * `recent_conv` endpoint Doubao's web app uses, executed in-page so it inherits
   * the session and needs no visible rendering. Mirrors tests/import-pagination.spec.ts.
   */
  // Fetch the first (user) message of a conversation — used as a fallback title
  // when Doubao's list API leaves `name` empty (unnamed conversations show their
  // first message as the title in the UI). Same in-page `cmd:3100` mechanism the
  // importer already uses for message counts, so it inherits the session and
  // works in a detached/hidden view.
  const DOUBAO_QUERY_STR =
    'version_code=20800&language=zh&device_platform=web&aid=497858&real_aid=497858&pkg_type=release_version'
  let _singleChainProbed = false

  const DOUBAO_ORIGIN = 'https://www.doubao.com'
  const DOUBAO_API_HEADERS = {
    Accept: 'application/json, text/plain, */*',
    'Content-Type': 'application/json; encoding=utf-8',
    'Agw-Js-Conv': 'str',
    Origin: DOUBAO_ORIGIN,
    Referer: `${DOUBAO_ORIGIN}/chat/`,
    'User-Agent': 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/124.0.0.0 Safari/537.36'
  } as const

  function formatDoubaoTime(v: unknown): string {
    const s = String(v || '').trim()
    if (!/^\d{10,13}(\.\d+)?$/.test(s)) return ''
    const num = Math.floor(Number(s))
    const ms = s.split('.')[0].length <= 10 ? num * 1000 : num
    const d = new Date(ms)
    if (isNaN(d.getTime())) return ''
    const p = (n: number) => String(n).padStart(2, '0')
    return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())} ${p(d.getHours())}:${p(d.getMinutes())}:${p(d.getSeconds())}`
  }

  let _doubaoCookieCache: { header: string; at: number } | null = null

  async function getDoubaoCookieHeader(view: BrowserView): Promise<string> {
    // Refresh at most once a minute. Re-reading the whole session cookie jar on
    // every request is very slow during the per-conversation resolution loop
    // (hundreds of calls).
    if (_doubaoCookieCache && _doubaoCookieCache.header && Date.now() - _doubaoCookieCache.at < 60000) {
      return _doubaoCookieCache.header
    }
    // Collect ALL cookies for the doubao domain. The in-page `credentials: include`
    // sends every cookie whose domain/path matches the request URL (including
    // path-scoped ones); filtering by domain replicates that. Scoping by a bare
    // `{ url }` would drop path-scoped session cookies and degrade the response.
    const allCookies = await view.webContents.session.cookies.get({})
    const header = allCookies
      .filter((c) => !!c.domain && c.domain.endsWith('doubao.com'))
      .map((c) => `${c.name}=${c.value}`)
      .join('; ')
    _doubaoCookieCache = { header, at: Date.now() }
    return header
  }

  // Main-process Doubao IM API call. Replaces in-page executeJavaScript(fetch(...))
  // so import no longer depends on the BrowserView renderer being visible/rendered
  // (a detached/off-screen renderer froze and hung import, and forced a UI switch).
  // A hard timeout ensures a stalled request never hangs the whole import.
  async function doubaoApiFetch(view: BrowserView, path: string, body: object): Promise<any> {
    const cookieHeader = await getDoubaoCookieHeader(view)
    const controller = new AbortController()
    const timer = setTimeout(() => controller.abort(), 15000)
    try {
      const resp = await fetch(`${DOUBAO_ORIGIN}${path}`, {
        method: 'POST',
        headers: { ...DOUBAO_API_HEADERS, Cookie: cookieHeader },
        body: JSON.stringify(body),
        signal: controller.signal
      })
      return await resp.json()
    } finally {
      clearTimeout(timer)
    }
  }

  /**
   * TODO-041 — read Doubao's own project list (same IM protocol as the
   * conversation enumeration) so a plain import can persist project names
   * without asking the user to open the「项目」sidebar first.
   */
  async function fetchDoubaoProjectGroups(view: BrowserView): Promise<DoubaoProjectRecord[]> {
    const projects: DoubaoProjectRecord[] = []
    const seenProjects = new Set<string>()
    const seenCursors = new Set<string>()
    let cursor: string | null = null

    for (let page = 0; page < 50; page++) {
      if (importCancelled) break
      const uplink: Record<string, unknown> = {
        limit: 100,
        include_invisible_projects: false,
        sort_type: 1,
        group_conversation_filter_param: { exclude_archive: true },
      }
      if (cursor) uplink.cursor = cursor
      const data = await doubaoApiFetch(view, `/im/project/list?${DOUBAO_QUERY_STR}`, {
        cmd: 4605,
        uplink_body: { list_projects_uplink_body: uplink },
        sequence_id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('' + Date.now() + Math.random()),
        channel: 2,
        version: '1'
      })
      if (data.status_code != null && Number(data.status_code) !== 0) {
        throw new Error(`Doubao project list failed: ${data.status_code}`)
      }
      if (importCancelled) break
      const parsed = parseDoubaoProjectListPage(data)
      for (const project of parsed.projects) {
        if (seenProjects.has(project.id)) continue
        seenProjects.add(project.id)
        projects.push(project)
      }
      if (!parsed.hasMore) break
      if (!parsed.nextCursor || seenCursors.has(parsed.nextCursor)) {
        throw new Error('Doubao project list pagination did not advance')
      }
      seenCursors.add(parsed.nextCursor)
      cursor = parsed.nextCursor
    }
    return projects
  }

  async function fetchDoubaoFirstMessage(
    view: BrowserView,
    id: string
  ): Promise<{ messages: any[]; info?: unknown }> {
    try {
      const body = {
        cmd: 3100,
        uplink_body: {
          pull_singe_chain_uplink_body: {
            conversation_id: id,
            anchor_index: 0,
            conversation_type: 3,
            direction: 1,
            limit: 10,
            ext: {},
            filter: { index_list: [] }
          }
        },
        sequence_id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('' + Date.now() + Math.random()),
        channel: 2,
        version: '1'
      }
      const data = await doubaoApiFetch(view, `/im/chain/single?${DOUBAO_QUERY_STR}`, body)
      const dl = (data.downlink_body && data.downlink_body.pull_singe_chain_downlink_body) || {}
      const info = {
        dlKeys: Object.keys(dl),
        convKeys: dl.conversation ? Object.keys(dl.conversation) : null,
        title: dl.title || dl.name || null,
        convTitle: (dl.conversation && (dl.conversation.title || dl.conversation.name)) || null
      }
      if (!_singleChainProbed) {
        _singleChainProbed = true
        try {
          writeFileSync(join(os.tmpdir(), `douxia-single_chain_probe-${Date.now()}.json`), JSON.stringify(info, null, 2))
        } catch { /* ignore */ }
      }
      const msgs = dl.messages || []
      return { messages: msgs, info }
    } catch (e) {
      return { messages: [], info: null }
    }
  }

  /**
   * Fetch Doubao's canonical conversation title via the `conversation/info` IM
   * API (cmd 1110). This is the authoritative title Doubao itself stores — it is
   * never a raw URL or a first-message blob, so it resolves the "title is a URL"
   * issue for shared-link conversations (e.g. "知乎分享链接"). Runs in-page so it
   * inherits the session; no navigation / DOM scraping required.
   */
  async function fetchDoubaoConversationInfo(view: BrowserView, id: string): Promise<string | null> {
    try {
      const body = {
        cmd: 1110,
        uplink_body: { get_conv_info_uplink_body: { conversation_id: id, ext: {}, bot_id: '', conversation_type: 3, option: { need_bot_info: true } } },
        sequence_id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('' + Date.now() + Math.random()),
        channel: 2,
        version: '1'
      }
      const data = await doubaoApiFetch(view, `/im/conversation/info?${DOUBAO_QUERY_STR}`, body)
      const info = (data.downlink_body && data.downlink_body.get_conv_info_downlink_body && data.downlink_body.get_conv_info_downlink_body.conversation_info) || null
      return (info && info.name) ? info.name : null
    } catch {
      return null
    }
  }

  interface DoubaoEnumeratedConversation {
    id: string
    title: string
    created_at?: string
    updated_at?: string
    projectId: string
  }

  async function fetchDoubaoConversationList(
    view: BrowserView,
    opts?: { localTitles?: Map<string, string> }
  ): Promise<DoubaoEnumeratedConversation[]> {
    const fmt = formatDoubaoTime

    try {
      if (importCancelled) return []
      const allConvs: (DoubaoEnumeratedConversation & { _create: string; _update: string })[] = []
      const seenIds = new Set<string>()
      let convVersion = 0
      let direction = 3
      let goodDir: number | null = null
      let hasMore = true
      let pages = 0
      const debug: any = { pages: [], firstDl: null, page1Probes: null }

      const buildBody = (cv: any, dir: any) => ({
        cmd: 3200,
        uplink_body: {
          pull_recent_conv_chain_uplink_body: {
            limit: 50,
            message_count_per_conv: 10,
            api_version: 1,
            conv_version: cv,
            direction: dir,
            // Matches the working doubao-free-api client: ask for complete
            // conversation metadata (names) so the list can carry titles directly.
            option: {
              not_need_message: true,
              need_complete_conversation: true,
              need_coco_conversation: true,
              need_coco_bot: true
            }
          }
        },
        sequence_id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('' + Date.now() + Math.random()),
        channel: 2,
        version: '1'
      })

      const fetchPage = async (cv: any, dir: any): Promise<any> => {
        try {
          const data = await doubaoApiFetch(view, `/im/chain/recent_conv?${DOUBAO_QUERY_STR}`, buildBody(cv, dir))
          if (data.status_code && data.status_code !== 0) return null
          return (data.downlink_body && data.downlink_body.pull_recent_conv_chain_downlink_body) || null
        } catch (e) {
          return null
        }
      }

      const pushCell = (conv: any): number => {
        if (!conv || !conv.conversation_id) return 0
        const cid = String(conv.conversation_id)
        if (!/^[0-9]+$/.test(cid)) return 0
        if (seenIds.has(cid)) return 0
        seenIds.add(cid)
        // The list API omits conversation-level timestamps, but each message
        // carries create_time. Use the newest message's time as the
        // conversation's last-activity time (messages are newest-first).
        const msgs = conv.messages || []
        let maxCt = -1
        for (const m of msgs) {
          const t = m && m.create_time != null ? Number(m.create_time) : NaN
          if (!isNaN(t) && t > maxCt) maxCt = t
        }
        const lastTime = maxCt >= 0 ? String(maxCt) : ''
        allConvs.push({
          id: cid,
          title: conv.name || conv.summary || conv.chat_title || conv.conv_name || conv.title || '',
          _create: conv.create_time || conv.created_at || '',
          _update: lastTime || conv.update_time || conv.updated_at || '',
          projectId: extractDoubaoProjectId(conv)
        })
        return 1
      }

      while (hasMore && pages < 50) {
        if (importCancelled) break
        let dl = await fetchPage(convVersion, direction)
        if (!dl) break
        if (pages === 0) debug.firstDl = dl
        let cells = dl.cells || []
        if (cells.length === 0) break

        let nextConv = dl.next_conv_version != null ? dl.next_conv_version : null
        const cvs: number[] = []
        for (const c of cells) {
          const cvv = c.conversation && c.conversation.conv_version
          if (cvv != null) cvs.push(Number(cvv))
        }
        let minCell = cvs.length ? Math.min(...cvs) : null

        let pageCount = 0
        for (const c of cells) pageCount += pushCell(c.conversation)

        debug.pages.push({
          page: pages, direction: direction, conv_version: convVersion,
          cellCount: cells.length, newCount: pageCount, has_more: dl.has_more, next_conv_version: nextConv
        })

        if (pageCount === 0 && pages > 0) {
          // Same ids returned -> the cursor was ignored. Probe (conv_version, direction)
          // combinations to find one that actually advances, then adopt it.
          const cands: [any, any][] = [
            [minCell, 2], [nextConv, 2], [String(nextConv), 2], [nextConv, 1], [minCell, 1], [String(minCell), 2]
          ]
          const probes: any[] = []
          let advanced = false
          for (const [pcv, pdir] of cands) {
            const pdl = await fetchPage(pcv, pdir)
            const pcells = pdl && pdl.cells ? pdl.cells : []
            let pnew = 0
            let pfirst: string | null = null
            for (const pc of pcells) {
              const pconv = pc.conversation
              if (!pconv || !pconv.conversation_id) continue
              const pid = String(pconv.conversation_id)
              if (!seenIds.has(pid)) pnew++
              if (!pfirst) pfirst = pid
            }
            probes.push({ conv_version: pcv, direction: pdir, cellCount: pcells.length, newCount: pnew, firstId: pfirst })
            if (pnew > 0 && !advanced) {
              advanced = true
              goodDir = pdir
              direction = pdir
              dl = pdl
              cells = pcells
              nextConv = pdl.next_conv_version != null ? pdl.next_conv_version : null
              const cvs2: number[] = []
              for (const c2 of pcells) {
                const cv2 = c2.conversation && c2.conversation.conv_version
                if (cv2 != null) cvs2.push(Number(cv2))
              }
              minCell = cvs2.length ? Math.min(...cvs2) : null
              for (const rc of pcells) pushCell(rc.conversation)
              debug.pages.push({ page: pages, direction: direction, conv_version: pcv, cellCount: pcells.length, note: 'probe-adopted' })
            }
          }
          debug.page1Probes = probes
          if (!advanced) break
        }

        const hm = dl.has_more
        hasMore = hm === true || hm === 'true' || hm === 1 || hm === '1'
        if (!hasMore && cells.length >= 50) hasMore = true
        if (hasMore) {
          const useCv = (minCell != null) ? minCell : nextConv
          if (useCv == null && cells.length < 50) hasMore = false
          else if (useCv != null) {
            convVersion = useCv
            direction = (goodDir != null) ? goodDir : 2
          } else {
            hasMore = false
          }
        }
        pages++
      }

      const list = allConvs
      // Diagnostics: always dump the real pagination shape to the system temp
      // folder so we can confirm the actual cursor/title field names offline.
      try {
        debug.resolvedSample = list.slice(0, 30).map((c: any) => ({
          id: c.id,
          title: c.title,
          created_at: fmt(c._create) || '',
          updated_at: fmt(c._update) || '',
          projectId: c.projectId
        }))
        const dumpPath = join(os.tmpdir(), `douxia-recent_conv-${Date.now()}.json`)
        writeFileSync(dumpPath, JSON.stringify(debug, null, 2))
        L.trace("ipc", `[import] dumped recent_conv diagnostics -> ${dumpPath}`)
      } catch { /* ignore */ }

      // Resolve titles + create time for conversations the list API left unnamed:
      // fetch the first (oldest) user message — Doubao displays that as the title
      // in the UI, and its create_time is the conversation's start time.
      // Skip the expensive fetch for conversations already imported with a
      // real title (re-import optimization): reuse the stored title.
      const localTitles = opts?.localTitles
      // Apply stored titles first (fast, no network), then resolve the rest
      // concurrently (bounded) so a large import doesn't stall on sequential calls.
      for (const c of list) {
        const knownTitle = localTitles?.get(c.id)
        if (knownTitle && !c.title) c.title = knownTitle
      }
      const needResolve = list.filter((c) => !c.title)
      const RESOLVE_CONCURRENCY = 10
      for (let ri = 0; ri < needResolve.length; ri += RESOLVE_CONCURRENCY) {
        if (importCancelled) break
        const batch = needResolve.slice(ri, ri + RESOLVE_CONCURRENCY)
        await Promise.all(
          batch.map(async (c) => {
            const apiTitle = await fetchDoubaoConversationInfo(view, c.id)
            if (apiTitle) c.title = apiTitle
            if (!c.title || !c._create) {
              const fm = await fetchDoubaoFirstMessage(view, c.id)
              const extracted = extractTitleAndCreateTime(fm.messages || [])
              if (!c.title && extracted.title) c.title = extracted.title
              if (extracted.created) c._create = extracted.created
            }
          })
        )
        L.clog("ipc", `[import] resolving titles ${Math.min(ri + RESOLVE_CONCURRENCY, needResolve.length)}/${needResolve.length}`)
      }
      const resolvedCount = list.filter((c) => c.title).length
      L.clog("ipc", `[import] title resolution done: ${resolvedCount}/${list.length} have titles`)
      return list.map((c: any) => ({
        id: c.id,
        title: c.title || '',
        created_at: fmt(c._create) || '',
        updated_at: fmt(c._update) || '',
        projectId: c.projectId || ''
      }))
    } catch {
      return []
    }
  }

  // Fetch ALL messages of a conversation via the paginated /im/chain/single API
  // (main process). This is the sole message source — it replaces the DOM scrape
  // (Phase A), so import no longer needs a visible renderer.
  async function fetchDoubaoMessages(
    view: BrowserView,
    id: string
  ): Promise<{
    messages: { role: 'user' | 'assistant'; content: string; attachments: AttachmentCandidate[] }[]
    maxIdx: number
    firstTime: string
    lastTime: string
  }> {
    const all: {
      idx: number
      role: 'user' | 'assistant'
      content: string
      attachments: AttachmentCandidate[]
      createTime: number
    }[] = []
    const seen = new Set<string>()
    let anchor = 9007199254740991
    let hasMore = true
    let pages = 0
    let globalMaxIdx = 0
    let firstCreate = 0
    let lastCreate = 0
    while (hasMore && pages < 50) {
      const body = {
        cmd: 3100,
        uplink_body: {
          pull_singe_chain_uplink_body: {
            conversation_id: id,
            anchor_index: anchor,
            conversation_type: 3,
            direction: 1,
            limit: 20,
            ext: {},
            filter: { index_list: [] }
          }
        },
        sequence_id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('' + Date.now() + Math.random()),
        channel: 2,
        version: '1'
      }
      const data = await doubaoApiFetch(view, `/im/chain/single?${DOUBAO_QUERY_STR}`, body)
      if (data.status_code && data.status_code !== 0) break
      const msgs = (data.downlink_body && data.downlink_body.pull_singe_chain_downlink_body && data.downlink_body.pull_singe_chain_downlink_body.messages) || []
      if (msgs.length === 0) break
      for (const m of msgs) {
        const mid = m.message_id
        if (seen.has(mid)) continue
        seen.add(mid)
        let text = ''
        let attachments: AttachmentCandidate[] = []
        try {
          const parsed = JSON.parse(m.content || '{}')
          text = (parsed && parsed.text) || ''
          // TODO-001: pull image/video attachments out of the message payload
          // (URLs already present in `text` are skipped by the collector).
          attachments = collectAttachmentsFromMessageContent(parsed, text)
          // The IM envelope may carry attachment fields beside `content`
          // (image lists, file records) — walk it too, same URL dedup applies.
          for (const extra of collectAttachmentsFromMessageContent(m, text)) {
            if (attachments.length >= 50) break
            if (!attachments.some((a) => a.url === extra.url)) attachments.push(extra)
          }
        } catch (e) {
          text = m.content || ''
        }
        // An image/video-only message has no text but must still be imported.
        if (!text && attachments.length === 0) continue
        const idx = parseInt(m.index_in_conv) || 0
        const role = m.user_type === 1 ? 'user' : 'assistant'
        const ct = m.create_time != null ? Number(m.create_time) : 0
        all.push({ idx, role, content: text, attachments, createTime: ct })
        if (idx > globalMaxIdx) globalMaxIdx = idx
        if (firstCreate === 0 || (ct > 0 && ct < firstCreate)) firstCreate = ct
        if (ct > lastCreate) lastCreate = ct
      }
      const minIdx = Math.min(...msgs.map((m: any) => parseInt(m.index_in_conv) || 0))
      anchor = minIdx
      const dl = data.downlink_body && data.downlink_body.pull_singe_chain_downlink_body
      hasMore = (dl && dl.has_more) !== false && msgs.length >= 20
      pages++
    }
    all.sort((a, b) => a.idx - b.idx)
    return {
      messages: all.map((m) => ({ role: m.role, content: m.content, attachments: m.attachments })),
      maxIdx: globalMaxIdx,
      firstTime: firstCreate ? formatDoubaoTime(String(firstCreate)) : '',
      lastTime: lastCreate ? formatDoubaoTime(String(lastCreate)) : ''
    }
  }

  // Shared flag to support cancelling an in-progress import (set by capture:cancel-import).
  let importCancelled = false

  // ── TODO-002: platform group capture ──────────────────────────────────
  // Ask a vendor preload for the platform-side groups it can see and which
  // conversations belong to each (Doubao「项目」folders, Yuanbao "Group").
  // Mirrors the capture:sidebar-result round-trip. Best-effort by design:
  // resolves [] on timeout or a malformed payload so a changed/hidden DOM can
  // never block an import — the stored group values simply stay untouched.
  // Tell the preload to wind its group scrape down whenever main stops
  // waiting for it (Stop pressed, or the 45s timeout fired) — otherwise the
  // page keeps expanding/clicking in the user's sidebar for nothing.
  function abortGroupScrape(reason: string): void {
    try {
      const dv = (global as any).__doubaoView
      if (dv && !dv.webContents.isDestroyed()) {
        dv.webContents.send('capture:groups-abort')
        L.clog("ipc", `[import] group capture abort sent (${reason})`)
      }
    } catch {
      /* view already gone — nothing to abort */
    }
  }

  // TODO-037: the gate/timeout/cancel logic lives in an Electron-free module
  // so all reasons are behaviourally tested; this is the main-process adapter.
  function requestVendorGroups(
    view: BrowserView,
    timeoutMs: number
  ): Promise<GroupCaptureResult> {
    return createGroupCaptureRequest({
      viewState: vendorViewStates.snapshot('doubao'),
      isViewDestroyed: () => view.webContents.isDestroyed(),
      sendRequest: () => view.webContents.send('capture:list-groups'),
      abort: abortGroupScrape,
      registerResolver: (resolver) => { (global as any).__groupsResolver = resolver },
      timeoutMs,
      logger: {
        info: (message) => L.clog("ipc", message),
        error: (message) => L.clogError("ipc", message),
      },
    })()
  }

  interface BrowserViewSnapshot {
    view: BrowserView
    bounds: ReturnType<BrowserView['getBounds']>
  }

  function snapshotBrowserViews(mainWindow: BrowserWindow): {
    views: BrowserViewSnapshot[]
    top: BrowserView | null
  } {
    const views = mainWindow.getBrowserViews()
    return {
      views: views.map((view) => ({ view, bounds: view.getBounds() })),
      top: views.length > 0 ? views[views.length - 1] : null,
    }
  }

  function restoreBrowserViews(
    mainWindow: BrowserWindow,
    snapshot: { views: BrowserViewSnapshot[]; top: BrowserView | null }
  ): void {
    for (const view of mainWindow.getBrowserViews()) {
      try { mainWindow.removeBrowserView(view) } catch { /* view already gone */ }
    }
    for (const { view, bounds } of snapshot.views) {
      if (view.webContents.isDestroyed()) continue
      try {
        mainWindow.addBrowserView(view)
        view.setBounds(bounds)
      } catch (err) {
        L.clogWarn('ipc', '[import] group capture view restore failed:', err)
      }
    }
    if (snapshot.top && !snapshot.top.webContents.isDestroyed()) {
      try { mainWindow.setTopBrowserView(snapshot.top) } catch { /* best effort */ }
    }
  }

  function attachDoubaoViewForCapture(mainWindow: BrowserWindow, view: BrowserView): void {
    const [width, height] = mainWindow.getContentSize()
    const bounds = {
      x: 180,
      y: 48,
      width: Math.max(1, width - 180),
      height: Math.max(1, height - 48),
    }
    if (!mainWindow.getBrowserViews().includes(view)) mainWindow.addBrowserView(view)
    view.setBounds(bounds)
    mainWindow.setTopBrowserView(view)
  }

  function waitForDoubaoGroupDomReadiness(view: BrowserView, timeoutMs: number): Promise<boolean> {
    return new Promise((resolveReady) => {
      let settled = false
      const resultChannel = 'capture:group-dom-readiness-result'
      const finish = (ready: boolean): void => {
        if (settled) return
        settled = true
        clearInterval(pollTimer)
        clearTimeout(timer)
        ipcMain.removeListener(resultChannel, listener)
        resolveReady(ready)
      }
      const listener = (_e: unknown, payload: { ready?: boolean }): void => {
        if (payload && payload.ready) finish(true)
      }
      const sendProbe = (): void => {
        if (view.webContents.isDestroyed()) return finish(false)
        try { view.webContents.send('capture:group-dom-readiness') } catch { finish(false) }
      }
      const pollTimer = setInterval(sendProbe, 400)
      const timer = setTimeout(() => finish(false), timeoutMs)
      ipcMain.on(resultChannel, listener)
      sendProbe()
    })
  }

  async function captureDoubaoGroupsWithAttachRetry(
    view: BrowserView,
    mainWindow: BrowserWindow,
    timeoutMs: number
  ): Promise<GroupCaptureResult> {
    let result = await requestVendorGroups(view, timeoutMs)
    // Use one snapshot for both the retry decision and the restore target.
    // Checking attachment separately could race with a late view attach and
    // leave a hidden view attached after restore.
    const snapshot = snapshotBrowserViews(mainWindow)
    const wasAttached = snapshot.views.some((item) => item.view === view)
    if (!shouldAttachDoubaoViewForRetry(result.reason, wasAttached)) return result
    const hidden = !wasAttached

    const boundsBefore = view.getBounds()
    L.clog('ipc', `[import] group capture ${result.reason ?? 'none'} on ${hidden ? 'hidden' : 'attached'} view — attaching Doubao view for one bounded retry`)
    try {
      attachDoubaoViewForCapture(mainWindow, view)
      const ready = await waitForDoubaoGroupDomReadiness(view, 6000)
      L.clog('ipc', `[import] group capture readiness after attach: ready=${ready}`)
      if (ready) result = await requestVendorGroups(view, timeoutMs)
    } catch (err) {
      L.clogError('ipc', '[import] group capture attach retry failed:', err)
    } finally {
      restoreBrowserViews(mainWindow, snapshot)
      // A hidden view was not in the snapshot, so restore its bounds explicitly.
      if (!wasAttached && !view.webContents.isDestroyed()) view.setBounds(boundsBefore)
    }
    return result
  }

  async function retryPendingDoubaoGroupSync(): Promise<void> {
    const attempt = takePendingGroupSyncAttempt()
    if (!attempt) return
    const view = (global as any).__doubaoView as BrowserView | null
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (!view || !mainWindow || view.webContents.isDestroyed()) {
      L.clogWarn('ipc', `[import] pending group repair skipped: view unavailable (attempt ${attempt.attempts})`)
      return
    }

    const result = await captureDoubaoGroupsWithAttachRetry(view, mainWindow, 45000)
    const mapping = planGroupMapping(result)
    if (mapping.size === 0) {
      L.clogWarn('ipc', `[import] pending group repair unavailable: ${result.reason ?? 'no ids'} (attempt ${attempt.attempts})`)
      return
    }

    const pendingMapping = new Map<string, string | null>()
    for (const id of attempt.conversationIds) {
      const name = mapping.get(id)
      if (name) pendingMapping.set(id, name)
    }
    if (pendingMapping.size > 0) {
      const changed = applyConversationGroupMapping('doubao', pendingMapping)
      L.clog('ipc', `[import] pending group repair: ids=${pendingMapping.size} rowsUpdated=${changed} (attempt ${attempt.attempts})`)
    }
    if (clearPendingDoubaoGroupSyncIfCovered(mapping.keys())) {
      L.clog('ipc', `[import] pending group repair cleared: all eligible ids captured`)
    }
  }

  if (process.env.DOUXIA_E2E === '1') {
    ;(global as any).__douxiaSetPendingDoubaoGroupSync = setPendingDoubaoGroupSync
    ;(global as any).__douxiaGetPendingDoubaoGroupSync = getPendingDoubaoGroupSync
    ;(global as any).__douxiaCaptureDoubaoGroupsWithAttachRetry = captureDoubaoGroupsWithAttachRetry
  }

  ipcMain.handle('capture:cancel-import', async () => {
    // Enumeration now runs in the main process (fetchDoubaoConversationList), so a
    // single module flag is enough — there is no in-page loop to mirror into.
    importCancelled = true
    // Unblock an in-flight group capture (it waits up to 45s for the preload);
    // settling it resolves [] and the importer re-checks importCancelled right
    // after the await, so Stop is not stuck behind the scrape.
    const pendingGroups = (global as any).__groupsResolver
    if (typeof pendingGroups === 'function') pendingGroups(null, 'CANCELLED')
    abortGroupScrape('cancel')
    return ok({ cancelled: true })
  })

  ipcMain.handle('capture:import-all', async (_e, mode?: 'full' | 'titles' | 'messages') => {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) return fail('LICENSE_GATE', gate)
    importCancelled = false
    const importMode = mode || 'full'
    const titlesOnly = importMode === 'titles'
    const messagesOnly = importMode === 'messages' // messages mode = no skip optimization
    // TODO-037: every successful result (including early cancels) carries a
    // group-capture summary so the UI can explain why no groups were synced.
    // `fail()` keeps the §3.1 `{success,error}` envelope unchanged — there are
    // no import counts on that path for a groupCapture summary to accompany.
    let groupCapture = buildGroupCaptureSummary(unavailableGroupCapture('VIEW_NOT_READY'))
    const doubaoView = (global as any).__doubaoView as BrowserView | null
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (!doubaoView) return fail('VIEW_NOT_READY', 'Doubao view not ready')
    if (!mainWindow) return fail('VIEW_NOT_READY', 'Main window not ready')

    try {
      // Surface an initial progress event so the UI progress bar + Stop button
      // appear immediately (the per-conversation loop only emits progress later).
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('capture:import-progress', { current: 0, total: 0, title: '正在准备导入…' })
      }
      const _vis = mainWindow ? (() => { try { return (mainWindow as any).getBrowserViews().includes(doubaoView as any) } catch { return 'n/a' } })() : 'n/a'
      L.clog("ipc", `[import][checkpoint] start: mode=${importMode} viewVisible=${_vis}`)
      // Disable auto-capture during import to prevent title overwrites
      doubaoView.webContents.send('capture:set-auto', false)

      // Ensure we're on doubao.com so the session cookies are present and fresh
      // (doubaoApiFetch reads them from the view's session).
      const currentUrl = doubaoView.webContents.getURL()
      if (!currentUrl.includes('doubao.com')) {
        await doubaoView.webContents.loadURL('https://www.doubao.com/chat/')
        await new Promise((r) => setTimeout(r, 3000))
      }

      // ═══ Enumerate ALL conversations via Doubao's `recent_conv` list API ═══
      // Paginate the `recent_conv` endpoint (the same one Doubao's web app uses)
      // via main-process Node fetch (doubaoApiFetch) using the view's session
      // cookies. No visible rendering is required; the DOM sidebar scrape that used
      // to run as a fallback is removed — this API list is the sole source.
      L.debug("ipc", '[import] Enumerating conversations via recent_conv API...')
      const apiConversations: DoubaoEnumeratedConversation[] =
        await fetchDoubaoConversationList(doubaoView, { localTitles: getLocalTitleMap() })
      L.debug("ipc", `[import] recent_conv API returned ${apiConversations.length} conversations`)
      L.clog("ipc", `[import][checkpoint] api-list: count=${apiConversations.length} withUpdatedAt=${apiConversations.filter((c) => c.updated_at).length} withTitle=${apiConversations.filter((c) => c.title).length}`)
      if (importCancelled) {
        L.clog("ipc", '[import] Cancelled during enumeration; aborting')
        // No gate or scrape ran yet — this is a cancellation, not a failed page.
        groupCapture = buildGroupCaptureSummary(unavailableGroupCapture('CANCELLED'))
        return ok({
          total: apiConversations.length, imported: 0, skipped: 0, errors: 0,
          cancelled: true, mode: importMode, groupCapture,
        })
      }
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('capture:import-progress', { current: 0, total: apiConversations.length, title: '正在扫描会话列表…' })
      }

      // ═══ ENUMERATION (sole source) ═══
      // The Doubao IM recent_conv API (paginated in fetchDoubaoConversationList) is
      // the only source of conversations now. The old DOM sidebar scroll + React
      // Fiber extraction required the view on-screen (UI switch) and slow scrolling;
      // both are removed.
      const sidebarItems = apiConversations
      const groupEligibleIds = sidebarItems.filter((s) => s.projectId).map((s) => s.id)
      L.clog(
        'ipc',
        `[import][checkpoint] group scope: apiCount=${apiConversations.length} groupEligibleCount=${groupEligibleIds.length}`
      )

      // Normalize scraped titles: doubao sidebar anchors can repeat the
      // conversation name N times in their textContent ("NameNameName"),
      // which would otherwise be stored verbatim as a corrupted title.
      for (const si of sidebarItems) {
        si.title = normalizeConversationTitle(si.title || '') || '未命名对话'
      }

      // CHECKPOINT: title + timestamp coverage after API enumeration.
      const _withTitle = sidebarItems.filter((s) => s.title).length
      const _withUpdated = sidebarItems.filter((s) => s.updated_at).length
      L.clog("ipc", `[import][checkpoint] after-merge: merged=${sidebarItems.length} withTitle=${_withTitle} withUpdatedAt=${_withUpdated}`)

      // Comprehensive offline-analysis dump so the import can be replayed/verified.
      try {
        const mergedDump = join(os.tmpdir(), `douxia-import-merged-${Date.now()}.json`)
        writeFileSync(mergedDump, JSON.stringify({
          capturedAt: new Date().toISOString(),
          sidebarItems: sidebarItems.map((s: any) => ({ id: s.id, title: s.title, updated_at: s.updated_at, created_at: s.created_at, projectId: s.projectId })),
          apiCount: apiConversations.length,
          groupEligibleCount: groupEligibleIds.length
        }, null, 2))
        L.trace("ipc", `[import] dumped merged import state -> ${mergedDump}`)
      } catch { /* ignore */ }

      if (sidebarItems.length === 0) {
        return fail('NO_CONVERSATIONS', '\u672a\u5728\u4fa7\u8fb9\u680f\u4e2d\u53d1\u73b0\u5bf9\u8bdd\u3002\u8bf7\u786e\u4fdd\u5df2\u767b\u5f55\u8c46\u5305\u5e76\u6253\u5f00\u804a\u5929\u9875\u9762\u3002')
      }

      // Keep API natural order — Doubao's sidebar is newest-first,
      // so we can break early when we find the first unchanged conversation.
      L.clog("ipc", `[import] Total conversations to import: ${sidebarItems.length} (API: ${apiConversations.length})`)

      if (importCancelled) {
        L.clog("ipc", '[import] Cancelled before writes; aborting')
        groupCapture = buildGroupCaptureSummary(unavailableGroupCapture('CANCELLED'))
        return ok({
          total: sidebarItems.length, imported: 0, skipped: 0, errors: 0,
          cancelled: true, mode: importMode, groupCapture,
        })
      }

      // ═══ TODO-002 / TODO-040 / TODO-041: capture the platform's「项目」membership ═══
      // The project list API is the primary source: it carries the real project
      // name for every `project_reference.project_id` seen in recent_conv, so
      // plain import works without visiting the「项目」page. The DOM scrape is
      // still attempted as a fallback for projects absent from that response.
      let apiGroupCaptureResult: GroupCaptureResult = unavailableGroupCapture('NO_PROJECT_SECTION')
      try {
        const projects = await fetchDoubaoProjectGroups(doubaoView)
        apiGroupCaptureResult = buildDoubaoProjectGroupResult(projects, sidebarItems)
        L.clog(
          'ipc',
          `[import][checkpoint] project list: projects=${projects.length} mappedGroups=${apiGroupCaptureResult.groups.length}`
        )
      } catch (err) {
        L.clogWarn('ipc', `[import] project list unavailable; keeping DOM group fallback: ${String(err)}`)
      }
      if (importCancelled) {
        L.clog("ipc", '[import] Cancelled during project list; skipping group capture')
        groupCapture = buildGroupCaptureSummary(unavailableGroupCapture('CANCELLED'))
        return ok({
          total: sidebarItems.length, imported: 0, skipped: 0, errors: 0,
          cancelled: true, mode: importMode, groupCapture,
        })
      }

      // Best-effort DOM scrape with one bounded attach retry for DOM_NOT_READY
      // or NO_CHAT_LINKS on a detached view.
      // Only ids actually found are touched — a conversation whose group cannot
      // be determined keeps its stored value.
      const domGroupCaptureResult = await captureDoubaoGroupsWithAttachRetry(doubaoView, mainWindow, 45000)
      const groupCaptureResult = mergeDoubaoGroupCaptureResults(apiGroupCaptureResult, domGroupCaptureResult)
      groupCapture = buildGroupCaptureSummary(groupCaptureResult)
      L.clog(
        "ipc",
        `[import][checkpoint] group capture: status=${groupCapture.status} reason=${groupCapture.reason ?? 'none'} folders=${groupCapture.folders} ids=${groupCapture.ids}`,
      )
      if (importCancelled) {
        L.clog("ipc", '[import] Cancelled during group capture; skipping group sync')
        return ok({
          total: sidebarItems.length, imported: 0, skipped: 0, errors: 0,
          cancelled: true, mode: importMode, groupCapture,
        })
      }
      // First-wins mapping; an unavailable capture plans nothing, so no stored
      // group value is cleared (fail-closed, §8.1 degrade rule).
      const idToGroup = new Map<string, string | null>(planGroupMapping(groupCaptureResult))
      // TODO-040: coverage compares only group-eligible API conversations;
      // ungrouped conversations are not reported as missing groups.
      if (groupCaptureResult.status === 'ok') {
        const coverage = evaluateGroupCoverage(groupEligibleIds, idToGroup.keys())
        groupCapture = buildGroupCaptureSummary(groupCaptureResult, coverage)
        L.clog(
          'ipc',
          `[import][checkpoint] group coverage: apiCount=${apiConversations.length} groupEligibleCount=${coverage.expected} capturedCount=${coverage.captured} missingCount=${coverage.missing}`
        )
        if (coverage.missing > 0) {
          L.clogWarn(
            "ipc",
            `[import][checkpoint] group coverage: expected=${coverage.expected} captured=${coverage.captured} missing=${coverage.missing} (partial) — first ${Math.min(coverage.missing, MISSING_ID_SAMPLE_LIMIT)} missing ids: ${coverage.missingSample.join(', ') || '(none)'}`
          )
        }
      } else {
        L.clog(
          'ipc',
          `[import][checkpoint] group coverage unavailable: apiCount=${apiConversations.length} groupEligibleCount=${groupEligibleIds.length} capturedCount=0 missingCount=0 reason=${groupCapture.reason ?? 'none'}`
        )
      }
      if (idToGroup.size > 0) {
        const changed = applyConversationGroupMapping('doubao', idToGroup)
        clearPendingDoubaoGroupSyncIfCovered(idToGroup.keys())
        L.clog("ipc", `[import][checkpoint] groups: folders=${groupCapture.folders} ids=${idToGroup.size} rowsUpdated=${changed} :: ${groupCaptureResult.groups.map((g) => `${g.name}(${g.ids.length})`).join(', ')}`)
      } else if (groupEligibleIds.length > 0) {
        const pending = setPendingDoubaoGroupSync(groupEligibleIds, groupCapture.reason)
        L.clogWarn(
          'ipc',
          `[import] groups: none captured (${groupCapture.reason ?? 'no ids'}) — pending repair for ${pending?.conversationIds.length ?? 0} group-eligible ids; stored group values left untouched`
        )
      } else {
        L.clog("ipc", `[import] groups: none captured (${groupCapture.reason ?? 'no ids'}) — stored group values left untouched`)
      }

      const imported: string[] = []
      const skipped: string[] = []
      const errors: string[] = []

      // ═══ STAGE 1 (titles-only): Insert titles only and return ═══
      if (titlesOnly) {
        L.clog("ipc", `[import] Titles-only mode: importing ${sidebarItems.length} titles`)
        let titleCount = 0
        for (let i = 0; i < sidebarItems.length; i++) {
          const item = sidebarItems[i]
          if (importCancelled) break
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('capture:import-progress', {
              current: i + 1,
              total: sidebarItems.length,
              title: item.title
            })
          }
          try {
            upsertConversationMeta({
              doubao_id: item.id,
              vendor: 'doubao',
              vendor_id: item.id,
              title: item.title || '未命名对话',
              source_url: `https://www.doubao.com/chat/${item.id}`,
              created_at: item.created_at,
              updated_at: item.updated_at,
              group_name: idToGroup.get(item.id) ?? undefined
            })
            titleCount++
          } catch (err: any) {
            L.errorWithStack("ipc", `[import] Error inserting title "${item.title}"`, err, 'IMPORT_TITLE_ERROR')
            errors.push(`${item.title}: ${err.message}`)
          }
        }
        return ok({
          total: sidebarItems.length,
          imported: titleCount,
          skipped: 0,
          errors: errors.length,
          errorDetails: errors,
          cancelled: importCancelled,
          mode: 'titles',
          groupCapture
        })
      }

      // Step 2: For each conversation, check if unchanged, then navigate and scrape
      L.clog("ipc", `[import][checkpoint] writes: total=${sidebarItems.length} starting DB write`)
      for (let i = 0; i < sidebarItems.length; i++) {
        const item = sidebarItems[i]
        if (importCancelled) break
        try {
          if (doubaoView.webContents.isDestroyed()) {
            L.clogError("ipc", '[import] BrowserView was destroyed, aborting')
            break
          }

          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('capture:import-progress', {
              current: i + 1,
              total: sidebarItems.length,
              title: item.title
            })
          }

          // ═══ SKIP CHECK: already imported with same doubao_id? ═══
          // In messages mode, skip this optimization for title-only conversations
          const existingConv = getConversationByDoubaoId(item.id)
          // Check if existing data looks corrupt (all same role = bad scraping)
          const existingNeedsRescrape = existingConv && existingConv.message_count > 1 && hasCorruptRoles(existingConv.id)
          // Title-only conversations need message import regardless of mode
          const isTitleOnly = existingConv && existingConv.import_stage === 'titles'
          if (!messagesOnly && existingConv && existingConv.message_count > 0 && !existingNeedsRescrape && !isTitleOnly) {
            // Fix title if sidebar has a better one (but don't touch updated_at here)
            if (item.title && item.title !== '未命名对话' && existingConv.title !== item.title) {
              updateConversationTimestamps(item.id, { title: item.title })
              L.clog("ipc", `[import] ${i + 1}/${sidebarItems.length}: TITLE FIX "${existingConv.title}" → "${item.title}"`)
            }

            // Quick API check to detect new messages. Doubao's update_time from
            // Fiber/API is unreliable, so we compare actual message data.
            //  - Fast path: if the conversation already has a stored max_msg_index,
            //    compare it against the server's max index (reliable, cheap — 1 message).
            //  - Legacy fallback: imports created before the max_msg_index column existed
            //    have max_msg_index = 0 and would always look "changed". For those we fetch
            //    message_count + 1 messages and compare BOTH the count (more than we have ⇒
            //    new messages) AND the newest message content. Requiring the count to match
            //    before trusting content means we never silently skip a conversation that
            //    merely gained a new — even identical-text — trailing message.
            // Very large conversations (≥200 messages) are re-scraped unconditionally; they
            // self-heal max_msg_index on that pass and use the fast index path afterwards.
            let apiMaxIdx = -1
            let apiCount = -1
            let apiNewestContent = ''
            const skipLimit = Math.min(existingConv.message_count + 1, 200)
            const largeConv = skipLimit === 200 && existingConv.message_count >= 200
            if (!largeConv) {
              try {
                const data = await doubaoApiFetch(doubaoView, `/im/chain/single?${DOUBAO_QUERY_STR}`, {
                  cmd: 3100,
                  uplink_body: {
                    pull_singe_chain_uplink_body: {
                      conversation_id: item.id,
                      anchor_index: 9007199254740991,
                      conversation_type: 3,
                      direction: 1,
                      limit: skipLimit,
                      ext: {},
                      filter: { index_list: [] }
                    }
                  },
                  sequence_id: (typeof crypto !== 'undefined' && crypto.randomUUID) ? crypto.randomUUID() : ('' + Date.now() + Math.random()),
                  channel: 2,
                  version: '1'
                })
                const msgs = (data.downlink_body && data.downlink_body.pull_singe_chain_downlink_body && data.downlink_body.pull_singe_chain_downlink_body.messages) || []
                if (data.status_code && data.status_code !== 0) {
                  // Error envelope (e.g. session expired): treat as UNKNOWN rather
                  // than "unchanged" — otherwise a transient failure would mark the
                  // first conversation unchanged and silently skip the whole import.
                  apiMaxIdx = -1
                  apiCount = -1
                  apiNewestContent = ''
                } else if (msgs.length === 0) {
                  apiMaxIdx = 0
                  apiCount = 0
                  apiNewestContent = ''
                } else {
                  let maxIdx = 0
                  let newestContent = ''
                  for (const m of msgs) {
                    const idx = parseInt(m.index_in_conv) || 0
                    if (idx > maxIdx) {
                      maxIdx = idx
                      const c = m.content
                      newestContent = (typeof c === 'string') ? c : JSON.stringify(c || '')
                    }
                  }
                  apiMaxIdx = maxIdx
                  apiCount = msgs.length
                  apiNewestContent = newestContent
                }
              } catch { apiMaxIdx = -1; apiCount = -1; apiNewestContent = '' }
            }

            const dbNewestContent = getNewestMessageContent(existingConv.id)
            L.clog("ipc", `[import] ${i + 1}/${sidebarItems.length}: SKIP-CHECK "${item.title}" db_msgs=${existingConv.message_count} db_max_idx=${existingConv.max_msg_index} api_max_idx=${apiMaxIdx} api_count=${apiCount}`)

            // Unchanged only when the server has no MORE messages than we stored and the
            // newest message content matches. The count gate prevents a freshly appended
            // (possibly identical) message from being hidden by a content-only match.
            const moreMessagesOnServer = apiCount > existingConv.message_count
            const unchangedByIndex = apiMaxIdx >= 0 && apiMaxIdx <= existingConv.max_msg_index
            const unchangedByContent =
              !moreMessagesOnServer &&
              apiCount >= 0 &&
              apiNewestContent.trim() !== '' &&
              dbNewestContent !== null &&
              dbNewestContent.trim() === apiNewestContent.trim()
            if (unchangedByIndex || unchangedByContent) {
              // Self-heal max_msg_index so next re-import uses the fast index path.
              if (apiMaxIdx >= 0) updateMaxMsgIndex(existingConv.id, apiMaxIdx)
              // Since sidebar is ordered newest-first, all subsequent
              // conversations are older and also unchanged → break (full mode only).
              if (messagesOnly) {
                L.clog("ipc", `[import] ${i + 1}/${sidebarItems.length}: UNCHANGED "${item.title}" but messages mode — continuing to check remaining`)
                skipped.push(item.title)
                continue
              }
              const remaining = sidebarItems.length - i
              L.clog("ipc", `[import] ${i + 1}/${sidebarItems.length}: UNCHANGED "${item.title}" (msgs=${existingConv.message_count}, maxIdx=${existingConv.max_msg_index}), skipping remaining ${remaining} older conversations`)
              for (let j = i; j < sidebarItems.length; j++) {
                skipped.push(sidebarItems[j].title)
              }
              break
            }

            // API has higher max index (or different content) — new messages exist, need to rescrape
            L.clog("ipc", `[import] ${i + 1}/${sidebarItems.length}: RESCRAPE "${item.title}" (maxIdx: db=${existingConv.max_msg_index} api=${apiMaxIdx})`)
          }

          const convUrl = `https://www.doubao.com/chat/${item.id}`
          // Fetch ALL messages via the Doubao IM API (main process). No navigation,
          // no DOM scraping, no renderer dependency — this replaces the old
          // loadURL + 3s wait + DOM Phase A + in-page Phase B pipeline entirely.
          let messages: { role: 'user' | 'assistant'; content: string; attachments?: AttachmentCandidate[] }[] = []
          let maxMsgIndex = 0
          let apiFirstTime = ''
          let apiLastTime = ''
          try {
            const apiResult = await fetchDoubaoMessages(doubaoView, item.id)
            messages = apiResult.messages
            maxMsgIndex = apiResult.maxIdx
            apiFirstTime = apiResult.firstTime
            apiLastTime = apiResult.lastTime
            L.clog("ipc", `[import] ${i + 1}/${sidebarItems.length}: API msgs=${messages.length} maxIdx=${apiResult.maxIdx} for "${item.title}"`)
          } catch (e) {
            L.clog("ipc", `[import] API message fetch failed for "${item.title}": ${e}`)
          }

          // Determine timestamps: prefer item times from enumeration > message API
          let createdAt: string | undefined = item.created_at
          let updatedAt: string | undefined = item.updated_at
          if (!createdAt && apiFirstTime) createdAt = apiFirstTime
          if (!updatedAt && apiLastTime) updatedAt = apiLastTime
          if (!createdAt && updatedAt) createdAt = updatedAt
          if (!updatedAt && createdAt) updatedAt = createdAt

          // Never overwrite existing messages with empty results
          const existingForMerge = getConversationByDoubaoId(item.id)
          if (messages.length === 0 && existingForMerge && existingForMerge.message_count > 0) {
            L.clog("ipc", `[import] ${i + 1}/${sidebarItems.length}: "${item.title}" - scrape returned 0 msgs, keeping existing ${existingForMerge.message_count} msgs`)
            // Only update title, NOT updated_at — we failed to get new messages,
            // so keep old timestamp to trigger re-scrape on next import
            if (item.title && item.title !== '未命名对话' && existingForMerge.title !== item.title) {
              updateConversationTimestamps(item.id, { title: item.title })
            }
            skipped.push(item.title)
            continue
          }

          // TODO-001: download real attachments to disk (data: URIs decoded,
          // http(s) fetched with the doubao session); failures demote to link.
          // Cookies are attached only for *.doubao.com hosts.
          await materializeAttachments(messages, {
            referer: `${DOUBAO_ORIGIN}/chat/`,
            cookieOrigin: DOUBAO_ORIGIN,
            resolveCookie: () => getDoubaoCookieHeader(doubaoView)
          })

          upsertConversation({
            doubao_id: item.id,
            title: item.title,
            source_url: convUrl,
            created_at: createdAt,
            updated_at: updatedAt,
            max_msg_index: maxMsgIndex,
            group_name: idToGroup.get(item.id) ?? undefined,
            messages
          })
          imported.push(item.title + (messages.length > 0 ? '' : ' (title only)'))
          L.clog("ipc", `[import] ${i + 1}/${sidebarItems.length}: "${item.title}" - ${messages.length} msgs${createdAt ? ' @' + createdAt : ''}`)
        } catch (err: any) {
          L.errorWithStack("ipc", `[import] Error importing "${item.title}"`, err, 'IMPORT_ERROR')
          errors.push(`${item.title}: ${err.message}`)
        }
      }

      L.clog("ipc", `[import][checkpoint] done: total=${sidebarItems.length} imported=${imported.length} skipped=${skipped.length} errors=${errors.length}`)
      return ok({
        total: sidebarItems.length,
        imported: imported.length,
        skipped: skipped.length,
        errors: errors.length,
        errorDetails: errors,
        cancelled: importCancelled,
        groupCapture
      })
    } catch (err: any) {
      return fail('IMPORT_ERROR', err.message)
    } finally {
      // Restore auto-capture if it was enabled
      if (doubaoView && !doubaoView.webContents.isDestroyed()) {
        const autoEnabled = getSetting('auto_capture') === 'true'
        if (autoEnabled) {
          doubaoView.webContents.send('capture:set-auto', true)
        }
      }
    }
  })

  // ─── Vendor-agnostic Import All ─────────────────────

  /**
   * Import all conversations from a vendor platform.
   * Uses the vendor's preload script for DOM/API specifics.
   */
  ipcMain.handle('capture:import-all-vendor', async (_e, vendorName: string, mode?: 'full' | 'titles' | 'messages') => {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) return fail('LICENSE_GATE', gate)
    importCancelled = false
    const importMode = mode || 'full'
    const titlesOnly = importMode === 'titles'
    const messagesOnly = importMode === 'messages'
    const engine = getEngine(vendorName)
    if (!engine) return fail('UNKNOWN_VENDOR', `Unknown vendor: ${vendorName}`)

    const getOrCreateVendorView = (global as any).__getOrCreateVendorView as ((name: string) => BrowserView | null) | undefined
    const view = getOrCreateVendorView ? getOrCreateVendorView(vendorName) : null
    const mainWindow = (global as any).__mainWindow as BrowserWindow | null
    if (!view || !mainWindow) return fail('VIEW_NOT_READY', `${engine.displayName} view not ready`)

    const impStart = Date.now()
    L.scenarioStart(`import-${vendorName}-${importMode}`, { scenarioName: 'import all vendor conversations', runId: L.cryptoRandomTrace() })
    L.scenarioStep('ipc', 'import.setup', { vendor: vendorName, mode: importMode })

    try {
      // Surface an initial progress event so the UI progress bar + Stop button
      // appear immediately (the per-conversation loop only emits progress later).
      if (mainWindow && !mainWindow.isDestroyed()) {
        mainWindow.webContents.send('capture:import-progress', { current: 0, total: 0, title: '正在准备导入…' })
      }
      // Disable auto-capture during import to prevent title overwrites
      view.webContents.send('capture:set-auto', false)

      // Ensure we're on the vendor's chat page
      const currentUrl = view.webContents.getURL()
      if (!currentUrl.includes(new URL(engine.homeUrl).hostname)) {
        await view.webContents.loadURL(engine.homeUrl)
        await new Promise((r) => setTimeout(r, 3000))
      }

      // ═══ PHASE 1: Try API interception to get ALL conversations ═══
      L.clog("ipc", `[import][${vendorName}] Phase 1: Trying API interception...`)

      // Clear stale API cache to prevent phantom items from previous imports
      ;(global as any).__lastApiListData = null

      let apiConversations: { id: string; title: string; created_at?: string; updated_at?: string }[] = []

      // Check if we have cached API list data from the fetch interceptor
      const cachedApiData = (global as any).__lastApiListData
      if (cachedApiData && Date.now() - cachedApiData.timestamp < 60000) {
        L.clog("ipc", `[import][${vendorName}] Found cached API list data from interceptor:`, cachedApiData.url)
        try {
          const data = cachedApiData.data
          let items: any[] | null = null
          if (Array.isArray(data?.data)) items = data.data
          else if (Array.isArray(data?.conversations)) items = data.conversations
          else if (Array.isArray(data?.items)) items = data.items
          else if (Array.isArray(data?.list)) items = data.list
          else if (data?.data?.conversations) items = data.data.conversations
          else if (data?.data?.items) items = data.data.items
          else if (data?.data?.list) items = data.data.list

          if (items && items.length > 0) {
            apiConversations = items
              .map((item: any) => ({
                id: String(item.id || item.conversation_id || item.conv_id || ''),
                title: item.title || item.name || item.summary || '',
                created_at: item.created_at || item.create_time || item.createTime || item.created || '',
                updated_at: item.updated_at || item.update_time || item.updateTime || item.updated || item.last_message_time || ''
              }))
              .filter((i: any) => i.id && i.id.length > 2)
          }
        } catch {
          // ignore
        }
      }

      if (apiConversations.length > 0) {
        L.clog("ipc", `[import][${vendorName}] API found ${apiConversations.length} conversations`)
      } else {
        L.clog("ipc", `[import][${vendorName}] API interception found nothing`)
      }

      // ═══ PHASE 2: Use preload's platform-specific sidebar scraper ═══
      L.clog("ipc", `[import][${vendorName}] Phase 2: Using preload sidebar scraper...`)

      // Pre-fetch local timestamps for skip logic
      const localTimestamps = getLocalTimestampMapByVendor(vendorName)
      L.clog("ipc", `[import][${vendorName}] Local DB has ${localTimestamps.size} conversations with timestamps`)

      // Delegate to preload's scrollAndScrapeSidebar (handles vendor-specific DOM)
      // Yuanbao preload returns { items, projectGroups }; others return { items: [...] }
      const sidebarResult: { items: { id: string; title: string }[]; projectGroups?: { name: string; start: number; count: number }[] } = await new Promise((resolve) => {
        // TODO-017: yuanbao's group scrape now click-navigates every group row
        // (click → read post-click URL → history.back) as part of the sidebar
        // preload pass (expand → group click-navigation → lazy scroll), so it
        // needs far more headroom than a pure DOM walk — 90s can cut the pass
        // short and lose all group attribution. Scoped to yuanbao only; every
        // other vendor keeps 90s, so working platforms are unaffected.
        const sidebarTimeoutMs = vendorName === 'yuanbao' ? 300000 : 90000
        const timeout = setTimeout(() => {
          ;(global as any).__sidebarResolver = null
          L.clog("ipc", `[import][${vendorName}] Sidebar scrape timed out after ${Math.round(sidebarTimeoutMs / 1000)}s`)
          resolve({ items: [], projectGroups: [] })
        }, sidebarTimeoutMs)

        ;(global as any).__sidebarResolver = (result: any) => {
          clearTimeout(timeout)
          if (Array.isArray(result)) {
            resolve({ items: result, projectGroups: [] })
          } else {
            resolve(result || { items: [], projectGroups: [] })
          }
        }
        view.webContents.send('capture:list-sidebar')
      })
      const domItems = sidebarResult.items
      const projectGroups = sidebarResult.projectGroups || []

      L.clog("ipc", `[import][${vendorName}] Preload sidebar scraper found ${domItems.length} conversations`)

      // If nothing found via preload, try a direct DOM dump for debugging
      if (domItems.length === 0) {
        L.clog("ipc", `[import][${vendorName}] WARNING: sidebar scraper returned 0. Dumping DOM for debug...`)
        const debugDom = await view.webContents.executeJavaScript(`
          (() => {
            var r = { url: window.location.href, title: document.title };
            var list = document.querySelector('.yb-tencent-yuanbao-list');
            if (list) {
              r.listExists = true;
              r.listChildCount = list.children.length;
              r.listChildren = Array.from(list.children).slice(0, 5).map((c,i) => ({
                idx: i, tag: c.tagName,
                cls: (c.className||'').toString().substring(0,100),
                text: (c.textContent||'').trim().substring(0,60)
              }));
            } else {
              r.listExists = false;
            }
            var nav = document.querySelector('.yb-nav__content');
            if (nav) {
              r.navChildCount = nav.children.length;
              r.navChildren = Array.from(nav.children).map((c,i) => ({
                idx: i, tag: c.tagName,
                cls: (c.className||'').toString().substring(0,80)
              }));
            }
            return r;
          })()
        `)
        L.clog("ipc", `[import][${vendorName}] Debug DOM:`, JSON.stringify(debugDom))
      }

      // ═══ PHASE 2.5: React Fiber extraction (only for doubao <a> links; skip for others) ═══
      const fiberData: any[] = vendorName === 'doubao' ? await view.webContents.executeJavaScript(`
          (() => {
            var results = [];
            var links = document.querySelectorAll('a[href*="/chat/"]');
            for (var i = 0; i < links.length; i++) {
              var link = links[i];
              var href = link.getAttribute('href') || '';
              var m = href.match(/\\/chat\\/([a-zA-Z0-9_-]+)/);
              if (!m) continue;
              var fiberKey = Object.keys(link).find(function(k) {
                return k.startsWith('__reactFiber');
              });
              if (!fiberKey) continue;
              try {
                var fiber = link[fiberKey];
                var f = fiber;
                for (var d = 0; d < 15 && f; d++) {
                  if (f.memoizedProps) {
                    var data = f.memoizedProps.conversation || f.memoizedProps.item || f.memoizedProps.data;
                    if (data && (data.conversation_id || data.id)) {
                      results.push({
                        id: String(data.conversation_id || data.id),
                        name: data.name || data.title || '',
                        update_time: String(data.update_time || data.updateTime || data.updated_at || data.updatedAt || ''),
                        pinned: !!data.pinned
                      });
                      break;
                    }
                  }
                  f = f.return;
                }
              } catch(e) {}
            }
            return results;
          })()
        `) : []
      L.clog("ipc", `[import][${vendorName}] React Fiber extracted metadata for ${fiberData.length} conversations`)

      // Build fiber lookup map
      const fiberMap = new Map<string, typeof fiberData[0]>()
      for (const fd of fiberData) {
        fiberMap.set(fd.id, fd)
      }

      // ═══ MERGE: API results + DOM results + Fiber data ═══
      const mergedMap = new Map<string, { id: string; title: string; created_at?: string; updated_at?: string }>()

      for (const item of apiConversations) {
        mergedMap.set(item.id, item)
      }
      for (const item of domItems) {
        const existing = mergedMap.get(item.id)
        if (existing) {
          // Don't let an empty DOM title blank a title already resolved from the
          // API (API now derives unnamed-conversation titles from the first message).
          if (item.title) existing.title = item.title
        } else {
          mergedMap.set(item.id, { id: item.id, title: item.title })
        }
      }
      // Enrich with fiber data
      for (const [id, entry] of mergedMap) {
        const fiber = fiberMap.get(id)
        if (fiber) {
          if (fiber.name) entry.title = fiber.name
          if (fiber.update_time && /^\d{10,13}$/.test(fiber.update_time)) {
            const ms = fiber.update_time.length <= 10 ? Number(fiber.update_time) * 1000 : Number(fiber.update_time)
            const dt = new Date(ms)
            const pad = (n: number) => n.toString().padStart(2, '0')
            const ts = `${dt.getFullYear()}-${pad(dt.getMonth() + 1)}-${pad(dt.getDate())} ${pad(dt.getHours())}:${pad(dt.getMinutes())}:${pad(dt.getSeconds())}`
            entry.updated_at = ts
            if (!entry.created_at) entry.created_at = ts
          }
        }
      }

      const sidebarItems = Array.from(mergedMap.values())

      if (sidebarItems.length === 0) {
        L.scenarioEnd('ipc', { totalSteps: 0, passed: 0, failed: 0, durationMs: Date.now() - impStart, failedSteps: [] })
        return fail('NO_CONVERSATIONS', `未在${engine.displayName}侧边栏中发现对话。请确保已登录并打开聊天页面。`)
      }

      L.clog("ipc", `[import][${vendorName}] Total conversations to import: ${sidebarItems.length} (API: ${apiConversations.length}, DOM: ${domItems.length}, Fiber: ${fiberData.length})`)

      // ═══ TODO-002: capture the platform's group membership (项目 / Group) ═══
      // Yuanbao's preload reports groups inline via projectGroups, indexed into
      // the ORIGINAL domItems order. Coverage rule:
      //   seen inside a group  → group name
      //   seen, in no group    → null (clears a stale group after a move-out)
      //   not seen this pass   → absent from the map → stored group untouched
      // (Doubao never reaches this handler — ConversationList routes it to
      // capture:import-all, which owns the doubao group scrape.)
      const idToGroup = new Map<string, string | null>()
      if (projectGroups.length > 0) {
        for (const item of domItems) idToGroup.set(item.id, null)
        for (const pg of projectGroups) {
          for (let k = pg.start; k < pg.start + pg.count; k++) {
            if (k < domItems.length && domItems[k]) idToGroup.set(domItems[k].id, pg.name)
          }
        }
        L.clog("ipc", `[import][${vendorName}] groups from preload sidebar:`, projectGroups.map(pg => `${pg.name}[${pg.start}+${pg.count}]`).join(', '))
      }
      if (importCancelled) {
        L.clog("ipc", `[import][${vendorName}] Cancelled before group sync — stored group values left untouched`)
      } else if (idToGroup.size > 0) {
        const groupedCount = Array.from(idToGroup.values()).filter((g) => g).length
        const groupRowsChanged = applyConversationGroupMapping(vendorName, idToGroup)
        L.clog("ipc", `[import][${vendorName}] group sync: seen=${idToGroup.size} grouped=${groupedCount} rowsUpdated=${groupRowsChanged}`)
      } else {
        L.clog("ipc", `[import][${vendorName}] groups: none captured — stored group values left untouched`)
      }

      // ═══ PHASE 3: For Yuanbao, call list API to get maxIndex for skip optimization ═══
      const yuanbaoMaxIndexMap = new Map<string, number>()
      if (vendorName === 'yuanbao') {
        try {
          const listResult = await view.webContents.executeJavaScript(`
            (async () => {
              try {
                const resp = await fetch('https://yuanbao.tencent.com/api/user/agent/conversation/list', {
                  method: 'POST',
                  credentials: 'include',
                  headers: { 'Content-Type': 'application/json' },
                  body: JSON.stringify({ agentId: 'naQivTmsDa', offset: 0, limit: 200, filterGoodQuestion: true })
                });
                const data = await resp.json();
                const convs = data.conversations || [];
                return convs.map(c => ({ id: c.id, maxIndex: c.maxIndex || 0, title: c.title || '' }));
              } catch(e) {
                return [];
              }
            })()
          `)
          for (const c of listResult) {
            yuanbaoMaxIndexMap.set(c.id, c.maxIndex)
          }
          L.clog("ipc", `[import][yuanbao] List API returned ${listResult.length} conversations with maxIndex`)
        } catch (err: any) {
          L.clog("ipc", `[import][yuanbao] List API call failed: ${err.message}`)
        }
      }

      // ═══ For Yuanbao: reorder items — chat group (API-covered) first, then project groups ═══
      // This ensures per-group BREAK works correctly within each group
      let yuanbaoChatCount = 0
      // Track per-group boundaries for project groups (for per-group BREAK)
      const yuanbaoProjectGroupRanges: { name: string; start: number; end: number }[] = []
      if (vendorName === 'yuanbao' && yuanbaoMaxIndexMap.size > 0) {
        const chatItems: typeof sidebarItems = []
        const projectItems: typeof sidebarItems = []
        for (const item of sidebarItems) {
          if (yuanbaoMaxIndexMap.has(item.id)) {
            chatItems.push(item)
          } else {
            projectItems.push(item)
          }
        }
        sidebarItems.length = 0
        sidebarItems.push(...chatItems, ...projectItems)
        yuanbaoChatCount = chatItems.length

        // Recompute per-group boundaries after reorder using the id→group map
        // built above (from the original domItems order) against the reordered
        // sidebarItems. Items with no group map to '' so consecutive ungrouped
        // items never open a phantom range.
        // Scan project items in sidebarItems and group consecutive items by group name
        let groupStart = -1
        let currentGroup = ''
        for (let j = yuanbaoChatCount; j < sidebarItems.length; j++) {
          const grp = idToGroup.get(sidebarItems[j].id) || ''
          L.clog("ipc", `[import][yuanbao]   sidebarItems[${j}]: "${sidebarItems[j].title}" id=${sidebarItems[j].id} group="${grp}"`)
          if (grp !== currentGroup) {
            if (currentGroup && groupStart >= 0) {
              yuanbaoProjectGroupRanges.push({ name: currentGroup, start: groupStart, end: j })
            }
            currentGroup = grp
            groupStart = j
          }
        }
        if (currentGroup && groupStart >= 0) {
          yuanbaoProjectGroupRanges.push({ name: currentGroup, start: groupStart, end: sidebarItems.length })
        }

        L.clog("ipc", `[import][yuanbao] Reordered: ${chatItems.length} chat-group items first, then ${projectItems.length} project-group items in ${yuanbaoProjectGroupRanges.length} groups:`, yuanbaoProjectGroupRanges.map(g => `${g.name}[${g.start}-${g.end}]`).join(', '))
      }

      const imported: string[] = []
      const skipped: string[] = []
      const errors: string[] = []

      // ═══ STAGE 1 (titles-only): Insert titles only and return ═══
      if (titlesOnly) {
        L.scenarioStepEnd('ipc', 'import.setup', 'success', Date.now() - impStart)
        L.scenarioStep('ipc', 'import.titles', { vendor: vendorName, count: sidebarItems.length })
        L.clog("ipc", `[import][${vendorName}] Titles-only mode: importing ${sidebarItems.length} titles`)
        let titleCount = 0
        for (let i = 0; i < sidebarItems.length; i++) {
          const item = sidebarItems[i]
          if (importCancelled) break
          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('capture:import-progress', {
              current: i + 1,
              total: sidebarItems.length,
              title: item.title
            })
          }
          try {
            upsertConversationMeta({
              vendor: vendorName,
              vendor_id: item.id,
              title: item.title || '未命名对话',
              source_url: `${engine.homeUrl.replace(/\/$/, '')}/chat/${item.id}`,
              created_at: item.created_at,
              updated_at: item.updated_at,
              group_name: idToGroup.get(item.id) ?? undefined
            })
            titleCount++
          } catch (err: any) {
            L.errorWithStack("ipc", `[import][${vendorName}] Error inserting title "${item.title}"`, err, 'IMPORT_TITLE_ERROR')
            errors.push(`${item.title}: ${err.message}`)
          }
        }
        L.scenarioStepEnd('ipc', 'import.titles', 'success', Date.now() - impStart)
        L.scenarioEnd('ipc', {
          totalSteps: sidebarItems.length,
          passed: titleCount,
          failed: errors.length,
          durationMs: Date.now() - impStart,
          failedSteps: errors,
        })
        return ok({
          total: sidebarItems.length,
          imported: titleCount,
          skipped: 0,
          errors: errors.length,
          errorDetails: errors,
          mode: 'titles'
        })
      }
      
      // For DeepSeek: extract userToken from page's localStorage for API calls
      let dsAuthToken: string | undefined
      if (vendorName === 'deepseek') {
        try {
          dsAuthToken = await view.webContents.executeJavaScript(`
            (function() {
              try {
                const ut = JSON.parse(localStorage.getItem('userToken') || '{}');
                return ut.value || '';
              } catch(e) { return ''; }
            })()
          `)
          L.clog("ipc", `[import][deepseek] Auth token extracted: ${dsAuthToken ? 'yes (' + dsAuthToken.length + ' chars)' : 'NO'}`)
        } catch (err: any) {
          L.clog("ipc", `[import][deepseek] Failed to extract auth token: ${err.message}`)
        }
      }

      // For GPT: preload already has fetch+XHR interception, just use SPA navigation
      // (No executeJavaScript injection needed)

      // Step 2: For each conversation, check if unchanged, then navigate and scrape
      for (let i = 0; i < sidebarItems.length; i++) {
        const item = sidebarItems[i]
        if (importCancelled) break
        try {
          if (view.webContents.isDestroyed()) {
            L.clogError("ipc", `[import][${vendorName}] BrowserView was destroyed, aborting`)
            break
          }

          if (mainWindow && !mainWindow.isDestroyed()) {
            mainWindow.webContents.send('capture:import-progress', {
              current: i + 1,
              total: sidebarItems.length,
              title: item.title
            })
          }

          // ═══ SKIP CHECK: already imported with same vendor_id? ═══
          // In messages mode, skip this optimization for title-only conversations
          const existingConv = getConversationByVendorId(vendorName, item.id)
          const existingNeedsRescrape = existingConv && existingConv.message_count > 1 && hasCorruptRoles(existingConv.id)
          // Title-only conversations need message import regardless of mode
          const isTitleOnly = existingConv && existingConv.import_stage === 'titles'
          if (!messagesOnly && existingConv && existingConv.message_count > 0 && !existingNeedsRescrape && !isTitleOnly) {
            // Fix title if sidebar has a better one
            if (item.title && item.title !== '未命名对话' && existingConv.title !== item.title) {
              updateConversationTimestampsByVendor(vendorName, item.id, {
                updated_at: item.updated_at || existingConv.updated_at,
                created_at: item.created_at || existingConv.created_at
              })
              L.clog("ipc", `[import][${vendorName}] ${i + 1}/${sidebarItems.length}: TITLE FIX "${existingConv.title}" → "${item.title}"`)
            }

            // ═══ Yuanbao: use maxIndex from list API for skip/break (chat group) ═══
            if (vendorName === 'yuanbao' && yuanbaoMaxIndexMap.has(item.id)) {
              const apiMaxIndex = yuanbaoMaxIndexMap.get(item.id)!
              const dbMaxIndex = existingConv.max_msg_index || 0

              if (apiMaxIndex <= dbMaxIndex && dbMaxIndex > 0) {
                if (messagesOnly) {
                  L.clog("ipc", `[import][yuanbao] ${i + 1}/${sidebarItems.length}: UNCHANGED "${item.title}" but messages mode — continuing to check remaining`)
                  skipped.push(item.title)
                  continue
                }
                const remaining = yuanbaoChatCount - i
                L.clog("ipc", `[import][yuanbao] ${i + 1}/${sidebarItems.length}: BREAK "${item.title}" — maxIndex ${apiMaxIndex} <= DB ${dbMaxIndex}, skipping remaining ${remaining} in chat group`)
                for (let j = i + 1; j < yuanbaoChatCount; j++) {
                  skipped.push(sidebarItems[j].title)
                }
                skipped.push(item.title)
                // Advance past remaining chat items; continue will move to project group
                i = yuanbaoChatCount - 1
                continue
              }
              // apiMaxIndex > dbMaxIndex — has new messages, fall through to import
              L.clog("ipc", `[import][yuanbao] ${i + 1}/${sidebarItems.length}: UPDATE "${item.title}" — maxIndex ${apiMaxIndex} > DB ${dbMaxIndex}, re-importing`)
            } else if (vendorName === 'yuanbao' && !yuanbaoMaxIndexMap.has(item.id)) {
              // Project group: chain API (/im/chain/single) doesn't work for project conversations.
              // We'll detect changes AFTER navigation by comparing intercepted message count with DB.
              // Fall through to navigate + retrieve messages.
              L.clog("ipc", `[import][yuanbao] ${i + 1}/${sidebarItems.length}: CHECK "${item.title}" — navigating to detect changes`)
            } else if (vendorName === 'deepseek') {
              // DeepSeek: sidebar doesn't provide timestamps, use message count comparison after API call.
              // Fall through to API call, then compare message count with DB.
              L.clog("ipc", `[import][deepseek] ${i + 1}/${sidebarItems.length}: CHECK "${item.title}" — calling API to detect changes`)
            } else if (vendorName === 'gpt') {
              // GPT: sidebar doesn't provide timestamps, use message count comparison after CDP capture.
              // Fall through to CDP capture, then compare message count with DB.
              L.clog("ipc", `[import][gpt] ${i + 1}/${sidebarItems.length}: CHECK "${item.title}" — capturing via CDP to detect changes`)
            } else {
              // Check if timestamps match (for non-Yuanbao/DeepSeek or when maxIndex not available)
              if (item.updated_at && existingConv.updated_at === item.updated_at) {
                if (messagesOnly) {
                  L.clog("ipc", `[import][${vendorName}] ${i + 1}/${sidebarItems.length}: UNCHANGED "${item.title}" but messages mode — continuing to check remaining`)
                  skipped.push(item.title)
                  continue
                }
                const remaining = sidebarItems.length - i
                L.clog("ipc", `[import][${vendorName}] ${i + 1}/${sidebarItems.length}: MATCH "${item.title}" — timestamps identical, skipping remaining ${remaining} conversations`)
                for (let j = i; j < sidebarItems.length; j++) {
                  skipped.push(sidebarItems[j].title)
                }
                break
              }

              // Timestamps differ — update them
              if (item.updated_at) {
                updateConversationTimestampsByVendor(vendorName, item.id, {
                  updated_at: item.updated_at,
                  created_at: item.created_at || item.updated_at
                })
                L.clog("ipc", `[import][${vendorName}] ${i + 1}/${sidebarItems.length}: SKIP "${item.title}" (${existingConv.message_count} msgs)`)
              } else {
                L.clog("ipc", `[import][${vendorName}] ${i + 1}/${sidebarItems.length}: SKIP "${item.title}" (${existingConv.message_count} msgs)`)
              }
              skipped.push(item.title)
              continue
            }
          }

          const convUrl = engine.getChatPageUrl(item.id)
          
          // DeepSeek: use direct API call from page's main world (has auth access)
          // Other vendors: navigate via sidebar click and scrape DOM
          let messages: { role: 'user' | 'assistant'; content: string; attachments?: AttachmentCandidate[] }[] = []
          
          if (vendorName === 'deepseek' && dsAuthToken) {
            // Direct API call from page context
            // Use two-step approach: set global vars first, then run IIFE
            // (avoids template literal interpolation issues with special chars in token)
            try {
              // Step 1: Set token and session ID as page globals (JSON.stringify handles all special chars)
              await view.webContents.executeJavaScript(
                `window.__dsToken = ${JSON.stringify(dsAuthToken)}; window.__dsSid = ${JSON.stringify(item.id)};`
              )
              // Step 2: Run the API call using the globals
              const apiResult = await view.webContents.executeJavaScript(`
                (async function() {
                  try {
                    var token = window.__dsToken;
                    var sid = window.__dsSid;
                    var resp = await fetch('/api/v0/chat/history_messages?chat_session_id=' + sid, {
                      headers: {
                        'Authorization': 'Bearer ' + token,
                        'Content-Type': 'application/json',
                        'x-client-bundle-id': 'com.deepseek.chat',
                        'x-client-platform': 'web',
                        'x-client-version': '2.0.0'
                      }
                    });
                    var data = await resp.json();
                    if (data.code !== 0) return { error: 'API error: ' + data.code };
                    var chatMessages = (data.data && data.data.biz_data && data.data.biz_data.chat_messages) || [];
                    var mapped = chatMessages.map(function(m) {
                      var role = (m.role === 'USER' || m.role === 'user') ? 'user' : 'assistant';
                      var content = '';
                      if (typeof m.content === 'string' && m.content.length > 0) {
                        content = m.content;
                      } else if (Array.isArray(m.fragments)) {
                        var parts = [];
                        for (var i = 0; i < m.fragments.length; i++) {
                          var f = m.fragments[i];
                          if (f.type === 'RESPONSE' || f.type === 'REQUEST') {
                            if (typeof f.content === 'string') parts.push(f.content);
                          } else if (f.type === 'THINK' && typeof f.content === 'string') {
                            parts.push('[think]' + f.content + '[/think]');
                          }
                        }
                        content = parts.join('\\n\\n');
                      }
                      return { role: role, content: content };
                    });
                    return {
                      messages: mapped,
                      // Raw messages ride along so the main process can run the
                      // shared attachment collector (TODO-001) — page-side JS
                      // inside executeJavaScript cannot import modules.
                      raw: chatMessages,
                      updated_at: (data.data && data.data.biz_data && data.data.chat_session) ? data.data.biz_data.chat_session.updated_at : '',
                      _debug: {
                        total: chatMessages.length,
                        firstRole: chatMessages[0] ? chatMessages[0].role : '',
                        firstContentLen: mapped[0] ? (mapped[0].content ? mapped[0].content.length : 0) : 0,
                        firstContentPreview: mapped[0] ? (mapped[0].content ? mapped[0].content.substring(0, 50) : '') : ''
                      }
                    };
                  } catch(e) {
                    return { error: 'JS error: ' + e.message };
                  }
                })()
              `)
              if (apiResult?.error) {
                L.clog("ipc", `[import][deepseek] API error for "${item.title}": ${apiResult.error}`)
                errors.push(`${item.title}: ${apiResult.error}`)
                continue
              }
              if (apiResult?.messages?.length > 0) {
                // TODO-001: the page-side mapper returns raw messages so the
                // shared attachment collector can run here (main process).
                const rawMsgs: any[] = Array.isArray(apiResult.raw) ? apiResult.raw : []
                messages = (apiResult.messages as any[]).map((m: any, i: number) => ({
                  ...m,
                  attachments: collectAttachmentsFromMessageContent(rawMsgs[i], m.content || '')
                }))
                // Diagnostic: log first message content length
                const firstContentLen = messages[0]?.content?.length || 0
                const debug = apiResult._debug
                L.clog("ipc", `[import][deepseek] API returned ${messages.length} msgs for "${item.title}", first msg content len: ${firstContentLen}`)
                if (debug) {
                  L.clog("ipc", `[import][deepseek]   debug: total=${debug.total}, firstRole=${debug.firstRole}, firstContentLen=${debug.firstContentLen}, preview="${debug.firstContentPreview}"`)
                }
              } else {
                L.clog("ipc", `[import][deepseek] API returned 0 msgs for "${item.title}"`)
              }
            } catch (err: any) {
              L.clog("ipc", `[import][deepseek] API call error: ${err.message}`)
              errors.push(`${item.title}: API call failed`)
              continue
            }
          } else if (vendorName === 'gpt') {
            // GPT: use Chrome DevTools Protocol to capture the conversation API response
            // Single combined listener to avoid listener replacement issues
            try {
              const dbg = view.webContents.debugger
              
              // Attach debugger and enable Network domain
              try {
                if (!dbg.isAttached()) {
                  dbg.attach()
                }
                await dbg.sendCommand('Network.enable')
              } catch (attachErr: any) {
                L.clog("ipc", `[import][gpt] Debugger attach failed for "${item.title}": ${attachErr.message}`)
                errors.push(`${item.title}: debugger attach failed`)
                continue
              }
              
              // Single combined listener for request tracking + response capture
              const targetUrl = `/backend-api/conversation/${item.id}`
              let targetRequestId: string | null = null
              
              const capturePromise = new Promise<{ messages: { role: 'user' | 'assistant'; content: string }[]; debug: string }>((resolve) => {
                const timeout = setTimeout(() => {
                  dbg.removeListener('message', combinedListener)
                  resolve({ messages: [], debug: 'timeout' })
                }, 15000)
                
                const combinedListener = (_event: any, method: string, params: any) => {
                  // Track request
                  if (method === 'Network.requestWillBeSent') {
                    const url = params?.request?.url || ''
                    if (url.includes(targetUrl) && !url.includes('/stream_status') && !url.includes('/textdocs') && !url.includes('/init')) {
                      targetRequestId = params.requestId
                      L.clog("ipc", `[import][gpt] CDP request: ${url} (id: ${params.requestId})`)
                    }
                  }
                  
                  // Log response metadata
                  if (method === 'Network.responseReceived' && params?.requestId === targetRequestId) {
                    L.clog("ipc", `[import][gpt] CDP responseReceived: status=${params?.response?.status}, mime=${params?.response?.mimeType}`)
                  }
                  
                  // ONLY get body on loadingFinished (not responseReceived - body not ready yet)
                  if (method === 'Network.loadingFinished' && params?.requestId === targetRequestId) {
                    L.clog("ipc", `[import][gpt] CDP loadingFinished, encodedDataLength=${params?.encodedDataLength}`)
                    
                    // Small delay to ensure body is fully buffered
                    setTimeout(() => {
                      dbg.sendCommand('Network.getResponseBody', { requestId: params.requestId })
                        .then((response: any) => {
                          const text = response.base64Encoded
                            ? Buffer.from(response.body, 'base64').toString('utf-8')
                            : response.body
                          L.clog("ipc", `[import][gpt] CDP body length: ${text.length}, base64: ${response.base64Encoded}, preview: ${text.slice(0, 200)}`)
                          clearTimeout(timeout)
                          dbg.removeListener('message', combinedListener)
                          try {
                            const data = JSON.parse(text)
                            if (data?.mapping) {
                              const mapping = data.mapping
                              const mappingKeys = Object.keys(mapping)
                              // Diagnostic: log first few nodes to understand structure
                              const sampleKeys = mappingKeys.slice(0, 3)
                              for (const sk of sampleKeys) {
                                const sampleNode = mapping[sk]
                                L.clog("ipc", `[import][gpt] mapping node "${sk}": keys=${Object.keys(sampleNode || {}).join(',')}, hasMessage=${!!sampleNode?.message}, authorRole=${sampleNode?.message?.author?.role || 'N/A'}, contentType=${typeof sampleNode?.message?.content}`)
                                if (sampleNode?.message?.content) {
                                  const ct = sampleNode.message.content
                                  L.clog("ipc", `[import][gpt]   content isArray=${Array.isArray(ct)}, keys=${Object.keys(ct || {}).join(',')}`)
                                }
                              }
                              const entries: { role: string; content: string; attachments: AttachmentCandidate[]; time: number }[] = []
                              for (const key of Object.keys(mapping)) {
                                const node = mapping[key]
                                if (node?.message?.content) {
                                  const role = node.message.author?.role || ''
                                  if (role === 'user' || role === 'assistant') {
                                    const content = node.message.content
                                    let ct = ''
                                    if (content?.parts && Array.isArray(content.parts)) {
                                      // ChatGPT format: { content_type: 'text', parts: ['text1', ...] }
                                      ct = content.parts.filter((p: any) => typeof p === 'string').join('\n')
                                    } else if (Array.isArray(content)) {
                                      for (const c of content) { if (c?.text) ct += c.text }
                                    } else if (typeof content === 'string') {
                                      ct = content
                                    }
                                    // TODO-001: image/video parts of this payload
                                    const attachments = collectAttachmentsFromMessageContent(content, ct)
                                    if (ct.length > 0 || attachments.length > 0) {
                                      entries.push({ role, content: ct.slice(0, 30000), attachments, time: node.message.create_time || 0 })
                                    }
                                  }
                                }
                              }
                              entries.sort((a, b) => a.time - b.time)
                              const msgs = entries.map(e => ({ role: e.role as 'user' | 'assistant', content: e.content, attachments: e.attachments }))
                              resolve({ messages: msgs, debug: `loadingFinished, msgs=${msgs.length}` })
                            } else {
                              resolve({ messages: [], debug: `no mapping, keys=${Object.keys(data || {}).join(',')}` })
                            }
                          } catch (pe: any) {
                            resolve({ messages: [], debug: `parse error: ${pe.message}` })
                          }
                        })
                        .catch((bodyErr: any) => {
                          L.clog("ipc", `[import][gpt] CDP getResponseBody error at loadingFinished: ${bodyErr.message}`)
                          // Retry once after 1s
                          setTimeout(() => {
                            dbg.sendCommand('Network.getResponseBody', { requestId: params.requestId })
                              .then((response: any) => {
                                const text = response.base64Encoded
                                  ? Buffer.from(response.body, 'base64').toString('utf-8')
                                  : response.body
                                L.clog("ipc", `[import][gpt] CDP retry body length: ${text.length}`)
                                clearTimeout(timeout)
                                dbg.removeListener('message', combinedListener)
                                try {
                                  const data = JSON.parse(text)
                                  if (data?.mapping) {
                                    const mapping = data.mapping
                                    const entries: { role: string; content: string; attachments: AttachmentCandidate[]; time: number }[] = []
                                    for (const key of Object.keys(mapping)) {
                                      const node = mapping[key]
                                      if (node?.message?.content) {
                                        const role = node.message.author?.role || ''
                                        if (role === 'user' || role === 'assistant') {
                                          const content = node.message.content
                                          let ct = ''
                                          if (Array.isArray(content)) {
                                            for (const c of content) { if (c?.text) ct += c.text }
                                          } else if (typeof content === 'string') {
                                            ct = content
                                          }
                                          // TODO-001: image/video parts of this payload
                                          const attachments = collectAttachmentsFromMessageContent(content, ct)
                                          if (ct.length > 0 || attachments.length > 0) {
                                            entries.push({ role, content: ct.slice(0, 30000), attachments, time: node.message.create_time || 0 })
                                          }
                                        }
                                      }
                                    }
                                    entries.sort((a, b) => a.time - b.time)
                                    const msgs = entries.map(e => ({ role: e.role as 'user' | 'assistant', content: e.content, attachments: e.attachments }))
                                    resolve({ messages: msgs, debug: `retry, msgs=${msgs.length}` })
                                  } else {
                                    resolve({ messages: [], debug: `retry no mapping` })
                                  }
                                } catch {
                                  resolve({ messages: [], debug: 'retry parse error' })
                                }
                              })
                              .catch(() => {
                                resolve({ messages: [], debug: `getResponseBody failed: ${bodyErr.message}` })
                              })
                          }, 1000)
                        })
                    }, 500)
                  }
                }
                
                dbg.on('message', combinedListener)
              })
              
              // Navigate to the conversation page
              try {
                await view.webContents.loadURL(convUrl)
              } catch {
                if (dbg.isAttached()) dbg.detach()
                errors.push(`${item.title}: navigation failed`)
                continue
              }
              
              // Wait for capture
              const result = await capturePromise
              
              // Detach debugger
              try { if (dbg.isAttached()) dbg.detach() } catch { /* ignore */ }
              
              L.clog("ipc", `[import][gpt] CDP result for "${item.title}": ${result.messages.length} msgs, debug: ${result.debug}`)
              
              if (result.messages.length > 0) {
                messages = result.messages.filter((m) => {
                  if (m.role === 'assistant') {
                    const isGreeting = m.content.startsWith('Hello!') ||
                      m.content.startsWith('Hi!') ||
                      m.content.startsWith('Hey!') ||
                      m.content.startsWith('How can I help') ||
                      m.content.startsWith('What can I help') ||
                      m.content.startsWith('I\'m running on') ||
                      m.content.startsWith('If you\'re using ChatGPT')
                    if (isGreeting) return false
                  }
                  return true
                })
                L.clog("ipc", `[import][gpt] ${messages.length} msgs after filtering for "${item.title}"`)
              } else {
                L.clog("ipc", `[import][gpt] CDP 0 msgs for "${item.title}", debug: ${result.debug}`)
              }
            } catch (err: any) {
              L.clog("ipc", `[import][gpt] CDP error: ${err.message}`)
              errors.push(`${item.title}: CDP failed`)
              try { const dbg = view.webContents.debugger; if (dbg.isAttached()) dbg.detach() } catch { /* ignore */ }
              continue
            }
          } else {
            // Non-DeepSeek: use loadURL + preload-based IPC interception
            try {
              await view.webContents.loadURL(convUrl)
            } catch {
              errors.push(`${item.title}: navigation failed`)
              continue
            }
            
            // For non-GPT vendors, wait for page load
            if (vendorName !== 'gpt') {
              await new Promise(r => setTimeout(r, 4000))
            }
            
            // Retrieve messages from preload via IPC
            try {
              const intercepted = await new Promise<any>((resolve) => {
                const timeout = setTimeout(() => {
                  ipcMain.removeListener('capture:intercepted-messages-result', handler)
                  resolve(null)
                }, 15000)
                
                const handler = (_e: any, data: any) => {
                  if (data.sessionId === item.id) {
                    clearTimeout(timeout)
                    ipcMain.removeListener('capture:intercepted-messages-result', handler)
                    resolve(data)
                  }
                }
                
                ipcMain.on('capture:intercepted-messages-result', handler)
                view.webContents.send('capture:get-intercepted-messages', item.id)
              })
              
              if (intercepted && intercepted.messages && intercepted.messages.length > 0) {
                messages = intercepted.messages
                L.clog("ipc", `[import][${vendorName}] Intercepted ${messages.length} msgs for "${item.title}"`)
              } else {
                L.clog("ipc", `[import][${vendorName}] No intercepted messages for "${item.title}"`)
              }
            } catch (err: any) {
              L.clog("ipc", `[import][${vendorName}] Interception error: ${err.message}`)
            }
          }

          // Determine timestamps
          let createdAt: string | undefined = item.created_at
          let updatedAt: string | undefined = item.updated_at

          // Yuanbao project group: per-group BREAK after message retrieval
          // If this is a project group conversation and message count matches DB, skip remaining in group
          if (vendorName === 'yuanbao' && !yuanbaoMaxIndexMap.has(item.id)) {
            const existingForGroupCheck = getConversationByVendorId(vendorName, item.id)
            const isTitleOnlyForGroup = existingForGroupCheck && existingForGroupCheck.import_stage === 'titles'
            if (!messagesOnly && !isTitleOnlyForGroup && existingForGroupCheck && existingForGroupCheck.message_count > 0 && messages.length === existingForGroupCheck.message_count) {
              const groupRange = yuanbaoProjectGroupRanges.find(g => i >= g.start && i < g.end)
              if (groupRange) {
                const groupRemaining = groupRange.end - i
                L.clog("ipc", `[import][yuanbao] ${i + 1}/${sidebarItems.length}: BREAK "${item.title}" — msg count ${messages.length} matches DB, skipping remaining ${groupRemaining} in group "${groupRange.name}"`)
                for (let j = i + 1; j < groupRange.end; j++) {
                  skipped.push(sidebarItems[j].title)
                }
                skipped.push(item.title)
                i = groupRange.end - 1
                continue
              } else {
                // No group range found, just skip this one
                L.clog("ipc", `[import][yuanbao] ${i + 1}/${sidebarItems.length}: SKIP "${item.title}" — msg count ${messages.length} matches DB`)
                skipped.push(item.title)
                continue
              }
            }
          }

          // DeepSeek: per-conversation BREAK after API call
          // DeepSeek has only one group (like Doubao), conversations ordered newest-first.
          // If message count matches DB, skip all remaining conversations.
          if (vendorName === 'deepseek') {
            const existingForDsCheck = getConversationByVendorId(vendorName, item.id)
            const isTitleOnlyForDs = existingForDsCheck && existingForDsCheck.import_stage === 'titles'
            if (!messagesOnly && !isTitleOnlyForDs && existingForDsCheck && existingForDsCheck.message_count > 0 && messages.length === existingForDsCheck.message_count) {
              const remaining = sidebarItems.length - i
              L.clog("ipc", `[import][deepseek] ${i + 1}/${sidebarItems.length}: BREAK "${item.title}" — msg count ${messages.length} matches DB, skipping remaining ${remaining} conversations`)
              for (let j = i + 1; j < sidebarItems.length; j++) {
                skipped.push(sidebarItems[j].title)
              }
              skipped.push(item.title)
              break
            }
          }

          // GPT: per-conversation BREAK after CDP capture
          // GPT has only one group (like Doubao), conversations ordered newest-first.
          // If message count matches DB, skip all remaining conversations.
          if (vendorName === 'gpt') {
            const existingForGptCheck = getConversationByVendorId(vendorName, item.id)
            const isTitleOnlyForGpt = existingForGptCheck && existingForGptCheck.import_stage === 'titles'
            if (!messagesOnly && !isTitleOnlyForGpt && existingForGptCheck && existingForGptCheck.message_count > 0 && messages.length === existingForGptCheck.message_count) {
              const remaining = sidebarItems.length - i
              L.clog("ipc", `[import][gpt] ${i + 1}/${sidebarItems.length}: BREAK "${item.title}" — msg count ${messages.length} matches DB, skipping remaining ${remaining} conversations`)
              for (let j = i + 1; j < sidebarItems.length; j++) {
                skipped.push(sidebarItems[j].title)
              }
              skipped.push(item.title)
              break
            }
          }

          // Never overwrite existing messages with empty results
          const existingForMerge = getConversationByVendorId(vendorName, item.id)
          if (messages.length === 0 && existingForMerge && existingForMerge.message_count > 0) {
            L.clog("ipc", `[import][${vendorName}] ${i + 1}/${sidebarItems.length}: "${item.title}" - scrape returned 0 msgs, keeping existing ${existingForMerge.message_count} msgs`)
            if (item.title && item.title !== '未命名对话') {
              updateConversationTimestampsByVendor(vendorName, item.id, {
                updated_at: item.updated_at || existingForMerge.updated_at,
                created_at: item.created_at || existingForMerge.created_at
              })
            } else if (item.updated_at) {
              updateConversationTimestampsByVendor(vendorName, item.id, {
                updated_at: item.updated_at,
                created_at: item.created_at || item.updated_at
              })
            }
            skipped.push(item.title)
            continue
          }

          // TODO-001: import real attachments with the vendor session; link-type
          // candidates (and failures) keep their URL untouched. Cookies are
          // host-scoped to the vendor origin.
          await materializeAttachments(messages, {
            referer: engine.homeUrl,
            cookieOrigin: engine.homeUrl,
            resolveCookie: cookieHeaderForView(view)
          })

          upsertConversation({
            vendor: vendorName,
            vendor_id: item.id,
            doubao_id: vendorName === 'doubao' ? item.id : undefined,
            title: item.title,
            source_url: convUrl,
            created_at: createdAt,
            updated_at: updatedAt,
            max_msg_index: vendorName === 'yuanbao' ? (yuanbaoMaxIndexMap.get(item.id) || messages.length) : undefined,
            group_name: idToGroup.get(item.id) ?? undefined,
            messages
          })
          imported.push(item.title + (messages.length > 0 ? '' : ' (title only)'))
          L.clog("ipc", `[import][${vendorName}] ${i + 1}/${sidebarItems.length}: "${item.title}" - ${messages.length} msgs${createdAt ? ' @' + createdAt : ''}`)
        } catch (err: any) {
          L.errorWithStack("ipc", `[import][${vendorName}] Error importing "${item.title}"`, err, 'IMPORT_ERROR')
          errors.push(`${item.title}: ${err.message}`)
        }
      }

      L.scenarioEnd('ipc', {
        totalSteps: sidebarItems.length,
        passed: imported.length,
        failed: errors.length,
        durationMs: Date.now() - impStart,
        failedSteps: errors,
      })
      return ok({
        total: sidebarItems.length,
        imported: imported.length,
        skipped: skipped.length,
        errors: errors.length,
        errorDetails: errors,
        cancelled: importCancelled
      })
    } catch (err: any) {
      L.scenarioError('ipc', 'import.run', err, 'IMPORT_ERROR')
      L.scenarioEnd('ipc', { totalSteps: 1, passed: 0, failed: 1, durationMs: Date.now() - impStart, failedSteps: ['import.run'] })
      return fail('IMPORT_ERROR', err.message)
    } finally {
      if (view && !view.webContents.isDestroyed()) {
        const autoEnabled = getSetting('auto_capture') === 'true'
        if (autoEnabled) {
          view.webContents.send('capture:set-auto', true)
        }
      }
    }
  })

  // ─── Tags ─────────────────────────────────────────

  ipcMain.handle('tags:list', async () => {
    try {
      return ok(listTags())
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('tags:create', async (_e, name: string, color?: string) => {
    try {
      return ok(createTag(name, color))
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('tags:update', async (_e, id: number, data: any) => {
    try {
      return ok(updateTag(id, data))
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('tags:delete', async (_e, id: number) => {
    try {
      deleteTag(id)
      return ok(null)
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('tags:batch-assign', async (_e, conversationIds: string[], tagIds: number[]) => {
    try {
      const count = batchAssignTags(conversationIds, tagIds)
      return ok({ assignedCount: count })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('tags:batch-remove', async (_e, conversationIds: string[], tagIds: number[]) => {
    try {
      const count = batchRemoveTags(conversationIds, tagIds)
      return ok({ removedCount: count })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  // ─── Knowledge Cards ──────────────────────────────

  ipcMain.handle('cards:list', async (_e, params) => {
    try {
      return ok(listKnowledgeCards(params))
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('cards:get', async (_e, id: number) => {
    try {
      const card = getKnowledgeCard(id)
      if (!card) return fail('NOT_FOUND', 'Card not found')
      return ok(card)
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('cards:update', async (_e, id: number, data: any) => {
    try {
      return ok(updateKnowledgeCard(id, data))
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('cards:delete', async (_e, id: number) => {
    try {
      deleteKnowledgeCard(id)
      return ok(null)
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  // ─── Export ───────────────────────────────────────

  ipcMain.handle('export:markdown', async (_e, conversationId: string) => {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) return fail('LICENSE_GATE', gate)
    try {
      const defaultDir = getSetting('export_default_dir') || desktopPath()
      const filePath = await exportMarkdown(conversationId, defaultDir)
      return ok({ filePath })
    } catch (err: any) {
      return fail('EXPORT_ERROR', err.message)
    }
  })

  ipcMain.handle('export:html', async (_e, conversationId: string) => {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) return fail('LICENSE_GATE', gate)
    try {
      const defaultDir = getSetting('export_default_dir') || desktopPath()
      const filePath = await exportHtml(conversationId, defaultDir)
      return ok({ filePath })
    } catch (err: any) {
      return fail('EXPORT_ERROR', err.message)
    }
  })

  ipcMain.handle('export:pdf', async (_e, conversationId: string) => {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) return fail('LICENSE_GATE', gate)
    try {
      const defaultDir = getSetting('export_default_dir') || desktopPath()
      const filePath = await exportPdf(conversationId, defaultDir)
      return ok({ filePath })
    } catch (err: any) {
      return fail('EXPORT_ERROR', err.message)
    }
  })

  ipcMain.handle('export:snippet', async (_e, conversationId: string) => {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) return fail('LICENSE_GATE', gate)
    try {
      const snippet = generateSnippet(conversationId)
      return ok({ snippet })
    } catch (err: any) {
      return fail('EXPORT_ERROR', err.message)
    }
  })

  ipcMain.handle('export:card-markdown', async (_e, cardId: number) => {
    try {
      const defaultDir = getSetting('export_default_dir') || desktopPath()
      const filePath = await exportCardMarkdown(cardId, defaultDir)
      return ok({ filePath })
    } catch (err: any) {
      return fail('EXPORT_ERROR', err.message)
    }
  })

  ipcMain.handle('export:batch-markdown', async (_e, conversationIds: string[]) => {
    const gate = coreFeatureBlockReason({ get: getSetting, set: setSetting })
    if (gate) return fail('LICENSE_GATE', gate)
    try {
      const defaultDir = getSetting('export_default_dir') || desktopPath()
      const filePaths = await batchExportMarkdown(conversationIds, defaultDir)
      return ok({ filePaths })
    } catch (err: any) {
      return fail('EXPORT_ERROR', err.message)
    }
  })

  ipcMain.handle('export:set-default-dir', async () => {
    try {
      const window = BrowserWindow.getFocusedWindow()
      const result = await dialog.showOpenDialog(window!, {
        title: '选择默认导出目录',
        properties: ['openDirectory']
      })
      if (result.canceled || !result.filePaths[0]) return ok({ changed: false })
      const dir = result.filePaths[0]
      setSetting('export_default_dir', dir)
      return ok({ changed: true, path: dir })
    } catch (err: any) {
      return fail('SETTINGS_ERROR', err.message)
    }
  })

  ipcMain.handle('export:get-default-dir', async () => {
    const dir = getSetting('export_default_dir')
    return ok({ path: dir || desktopPath(), isCustom: !!dir })
  })

  ipcMain.handle('export:clear-default-dir', async () => {
    setSetting('export_default_dir', '')
    return ok(null)
  })

  // ─── Knowledge Notes (Phase 1: generation, Phase 3: history/git/CLI) ──

  // NOTE_DEFAULTS lives with NOTE_KEYS in notes/generate.ts — one source for
  // config-get and the generation pipeline (plan §3).

  const NOTE_BOOL_KEYS = ['note_git_auto_push', 'note_subdir_by_topic'] as const

  // Plan §12.4: forward generate.ts phase events to the renderer as
  // `notes:on-progress` (capture:import-progress pattern). The window is read
  // at send time so a closed window degrades to a dropped event, not a crash.
  const notesOnProgress = (event: NoteProgressEvent): void => {
    try {
      const mainWindow = (global as any).__mainWindow as BrowserWindow | null
      mainWindow?.webContents.send('notes:on-progress', event)
    } catch {
      // window destroyed mid-run — the settle (result/error) still reaches the caller
    }
  }

  const noteRequest = (req: {
    conversationIds: string[]
    format?: string
    autoPush?: unknown
  }): GenerateRequest => ({
    conversationIds: (Array.isArray(req?.conversationIds) ? req.conversationIds : []).filter(
      (x): x is string => typeof x === 'string'
    ),
    format: (req?.format ?? 'auto') as GenerateRequest['format'],
    // Only a real boolean can override the stored setting (plan §12.2 switch).
    autoPush: typeof req?.autoPush === 'boolean' ? req.autoPush : undefined,
    onProgress: notesOnProgress
  })

  // Shared by notes:generate / notes:preview / notes:regenerate — the failure vocabulary is one.
  function notesFail(err: any) {
    const code = err?.message || ''
    if (code.startsWith('NOTE_FOLDER_NOT_SET')) {
      return fail('NOTE_FOLDER_NOT_SET', '请先在设置中选择知识笔记目录')
    }
    if (code.startsWith('CONVERSATION_NOT_FOUND')) {
      return fail('CONVERSATION_NOT_FOUND', '对话不存在或已被删除')
    }
    if (code.startsWith('FORMAT_UNSUPPORTED')) {
      return fail('FORMAT_UNSUPPORTED', '未知的输出格式')
    }
    if (err?.message === 'AI_NOT_CONFIGURED') {
      return fail('AI_NOT_CONFIGURED', '请先在设置中配置 AI 服务')
    }
    if (code.startsWith('WRITE_FAILED')) {
      return fail('WRITE_FAILED', code)
    }
    return fail('AI_ERROR', err?.message)
  }

  ipcMain.handle('notes:generate', async (_e, req: { conversationIds: string[]; format?: string; autoPush?: unknown }) => {
    try {
      return ok(await generateNote(noteRequest(req)))
    } catch (err: any) {
      return notesFail(err)
    }
  })

  // Phase 2 (plan §6): generate without touching disk, for UI preview/confirm.
  // No onProgress here: preview must not stream `notes:on-progress` — nothing
  // would settle the renderer's generating state for a run that writes nothing.
  ipcMain.handle('notes:preview', async (_e, req: { conversationIds: string[]; format?: string }) => {
    try {
      return ok(await previewNote({ ...noteRequest(req), onProgress: undefined }))
    } catch (err: any) {
      return notesFail(err)
    }
  })

  ipcMain.handle('notes:config-get', async () => {
    try {
      const raw: Record<string, string> = {}
      for (const k of NOTE_KEYS) raw[k] = getSetting(k) || NOTE_DEFAULTS[k]
      return ok({
        note_local_folder: raw.note_local_folder,
        note_repo_url: raw.note_repo_url,
        note_default_format: raw.note_default_format,
        note_git_auto_push: raw.note_git_auto_push === 'true',
        note_subdir_by_topic: raw.note_subdir_by_topic === 'true',
        // TODO-007: last-used sync source, plus the `~`-expanded default the
        // renderer shows as a placeholder (the renderer cannot expand `~`).
        note_skill_source: raw.note_skill_source,
        skill_source_default: defaultSkillSourceDir()
      })
    } catch (err: any) {
      return fail('INTERNAL_ERROR', err.message)
    }
  })

  ipcMain.handle('notes:config-set', async (_e, entries: Record<string, string | boolean>) => {
    try {
      if (!entries || typeof entries !== 'object') return fail('INVALID_INPUT', '参数无效')
      // Validate EVERY entry before writing any — a rejected batch must not
      // half-apply (caller would see failure while state changed).
      for (const [k, v] of Object.entries(entries)) {
        if (!(NOTE_KEYS as readonly string[]).includes(k)) {
          return fail('INVALID_KEY', `未知配置项: ${k}`)
        }
        const val = String(v)
        if (k === 'note_default_format' && !['auto', 'brief', 'single', 'folder'].includes(val)) {
          return fail('INVALID_FORMAT', `未知格式: ${val}`)
        }
        if ((NOTE_BOOL_KEYS as readonly string[]).includes(k) && val !== 'true' && val !== 'false') {
          return fail('INVALID_VALUE', `${k} 只接受 true|false: ${val}`)
        }
      }
      // Write pass in ONE transaction: a mid-loop DB error must roll the
      // whole batch back, not half-apply keys that passed validation.
      const toWrite = Object.entries(entries)
      getDb().transaction(() => {
        for (const [k, v] of toWrite) setSetting(k, String(v))
      })()
      return ok(true)
    } catch (err: any) {
      return fail('INTERNAL_ERROR', err.message)
    }
  })

  // Optional `title` (TODO-007): the same picker doubles as the skill sync
  // source chooser; omitting it keeps the knowledge-note wording unchanged.
  ipcMain.handle('notes:pick-folder', async (_e, title?: string) => {
    try {
      const window = BrowserWindow.getFocusedWindow()
      const result = await dialog.showOpenDialog(window!, {
        title: typeof title === 'string' && title.trim() ? title.trim() : '选择知识笔记目录',
        properties: ['openDirectory', 'createDirectory']
      })
      if (result.canceled || !result.filePaths[0]) return ok(null)
      return ok(result.filePaths[0])
    } catch (err: any) {
      return fail('INTERNAL_ERROR', err.message)
    }
  })

  // TODO-007: refresh the embedded create-knowledge-doc skill from a local folder.
  // Whitelist-first — a source missing any required file aborts before a single
  // byte is written, so the shipped snapshot can never be half-overwritten.
  ipcMain.handle('notes:sync-skill', async (_e, req: { sourceDir?: string }) => {
    const sourceDir = typeof req?.sourceDir === 'string' ? req.sourceDir.trim() : ''
    if (!sourceDir) {
      L.warn('notes', 'sync-skill: empty source dir', { status: 'error', error: 'INVALID_INPUT' })
      return fail('INVALID_INPUT', '请选择技能源文件夹')
    }
    try {
      // sync.ts logs the start / branch / done trace for the run itself.
      return ok(syncSkillFromSource(sourceDir))
    } catch (err: any) {
      if (err?.code === 'SKILL_SOURCE_INCOMPLETE') {
        return fail('SKILL_SOURCE_INCOMPLETE', err.message)
      }
      L.error('notes', 'sync-skill: failed', {
        source_dir: sourceDir,
        status: 'error',
        error: err?.message
      })
      return fail('SKILL_SYNC_FAILED', err?.message)
    }
  })

  // Phase 3: generation history (plan §5/§7) — list / open / regenerate / drop record.

  // Design Phase 1/§7 has-doc-map: per-conversation note counts for the list badge.
  ipcMain.handle('notes:has-doc-map', async (_e, conversationIds?: string[]) => {
    try {
      const ids = Array.isArray(conversationIds)
        ? conversationIds.filter((x): x is string => typeof x === 'string')
        : []
      return ok(getNoteDocCountMap(ids))
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  // Plan §12.5: per-conversation「需更新」flag map (only offending ids are listed).
  ipcMain.handle('notes:outdated-map', async (_e, conversationIds?: string[]) => {
    try {
      const ids = Array.isArray(conversationIds)
        ? conversationIds.filter((x): x is string => typeof x === 'string')
        : []
      return ok(getNoteOutdatedMap(ids))
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  // Plan §12.3: notes whose sources include this conversation (detail page block).
  ipcMain.handle('notes:list-by-conversation', async (_e, conversationId: string) => {
    try {
      if (typeof conversationId !== 'string' || !conversationId) {
        return fail('INVALID_INPUT', '参数无效')
      }
      return ok({ items: listNotesForConversation(conversationId) })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('notes:list', async (_e, params?: { page?: number; pageSize?: number }) => {
    try {
      const page = Math.max(1, Number(params?.page) || 1)
      const pageSize = Math.min(200, Math.max(1, Number(params?.pageSize) || 50))
      const result = listGeneratedNotes({ page, pageSize })
      return ok({ ...result, items: withOutdated(result.items) })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('notes:open-folder', async (_e, id: number) => {
    try {
      const note = getGeneratedNote(Number(id))
      if (!note) return fail('NOT_FOUND', '笔记记录不存在')
      // Design §6: 所在目录 — the folder holding the note's own files (which may
      // be a per-topic subdir), not the configured root.
      const first = note.rel_paths[0]
      const dir = first ? dirname(join(note.local_folder, first)) : note.local_folder
      // TODO-009: a hand-deleted folder is a normal user action, not a broken
      // feature — shell.openPath reports it with the same bare "Failed to open
      // path" as a real open failure, so check existence first and return the
      // dedicated code the renderer maps to actionable guidance.
      if (!existsSync(dir)) {
        L.warn('notes', 'open-folder: note folder missing on disk', {
          rel_path: first ?? '',
          status: 'missing'
        })
        return fail('FOLDER_MISSING', '笔记目录已不在原位置')
      }
      // shell.openPath resolves to an empty string on success, else the error text.
      const error = await shell.openPath(dir)
      if (error) return fail('OPEN_FAILED', error)
      return ok(true)
    } catch (err: any) {
      return fail('INTERNAL_ERROR', err.message)
    }
  })

  // Plan §12.3 「预览」: open one note file with the OS default app. relPath must
  // be one of the record's own rel_paths and must resolve inside its folder —
  // this handler takes renderer input, so path traversal gets rejected here.
  ipcMain.handle('notes:open-file', async (_e, params: { id: number; relPath: string }) => {
    try {
      const note = getGeneratedNote(Number(params?.id))
      if (!note) return fail('NOT_FOUND', '笔记记录不存在')
      const relPath = params?.relPath
      if (typeof relPath !== 'string' || !note.rel_paths.includes(relPath)) {
        return fail('INVALID_INPUT', '文件不属于该笔记记录')
      }
      const root = resolve(note.local_folder)
      const full = resolve(root, relPath)
      // TODO-006 §1: never compare with a hard-coded '/' separator — on win32
      // `resolve` yields backslashes, which made the old prefix test reject
      // every valid rel_path (「预览」was unusable on Windows).
      if (!isInsideRoot(root, full)) {
        L.warn('notes', 'open-file: resolved path escapes the note folder, rejected', {
          rel_path: relPath,
          status: 'rejected'
        })
        return fail('INVALID_INPUT', '非法文件路径')
      }
      // TODO-009: same for the file itself — a hand-deleted .md must surface
      // FILE_MISSING (mapped to 重新生成 guidance by the renderer) instead of
      // shell.openPath's bare English error. Ownership + traversal guards above
      // run first, existence only after them.
      if (!existsSync(full)) {
        L.warn('notes', 'open-file: note file missing on disk', {
          rel_path: relPath,
          status: 'missing'
        })
        return fail('FILE_MISSING', '笔记文件已不在原位置')
      }
      const error = await shell.openPath(full)
      if (error) return fail('OPEN_FAILED', error)
      return ok(true)
    } catch (err: any) {
      return fail('INTERNAL_ERROR', err.message)
    }
  })

  // TODO-012 §12.3: read one note file back for the in-app preview dialog — the
  // external open above is now the fallback, not the preview itself. Same three
  // guards as notes:open-file (ownership → traversal → existence), then a size
  // cap and readability check: renderer input is untrusted, and a 2 MB ceiling
  // keeps the dialog from choking on an oversized or runaway file.
  const NOTE_PREVIEW_MAX_BYTES = 2 * 1024 * 1024
  ipcMain.handle('notes:get-content', async (_e, params: { id: number; relPath: string }) => {
    try {
      const note = getGeneratedNote(Number(params?.id))
      if (!note) return fail('NOT_FOUND', '笔记记录不存在')
      const relPath = params?.relPath
      if (typeof relPath !== 'string' || !note.rel_paths.includes(relPath)) {
        L.warn('notes', 'get-content: file does not belong to the note record', {
          rel_path: typeof relPath === 'string' ? relPath : '<non-string>',
          status: 'rejected'
        })
        return fail('INVALID_INPUT', '文件不属于该笔记记录')
      }
      const root = resolve(note.local_folder)
      const full = resolve(root, relPath)
      if (!isInsideRoot(root, full)) {
        L.warn('notes', 'get-content: resolved path escapes the note folder, rejected', {
          rel_path: relPath,
          status: 'rejected'
        })
        return fail('INVALID_INPUT', '非法文件路径')
      }
      if (!existsSync(full)) {
        L.warn('notes', 'get-content: note file missing on disk', {
          rel_path: relPath,
          status: 'missing'
        })
        return fail('FILE_MISSING', '笔记文件已不在原位置')
      }
      const st = statSync(full)
      if (!st.isFile()) {
        L.warn('notes', 'get-content: path is not a regular file', {
          rel_path: relPath,
          status: 'rejected'
        })
        return fail('INVALID_INPUT', '不是普通文件')
      }
      if (st.size > NOTE_PREVIEW_MAX_BYTES) {
        L.warn('notes', 'get-content: note file exceeds the preview size cap', {
          rel_path: relPath,
          size: st.size,
          status: 'too_large'
        })
        return fail('TOO_LARGE', '笔记文件过大，无法在应用内预览')
      }
      const content = readFileSync(full, 'utf-8')
      return ok({ content, relPath })
    } catch (err: any) {
      // A file deleted between existsSync and readFileSync is "missing", not
      // "unreadable" — the renderer must show the TODO-009 regenerate guidance.
      if (err?.code === 'ENOENT') {
        L.warn('notes', 'get-content: note file vanished mid-read', { status: 'missing' })
        return fail('FILE_MISSING', '笔记文件已不在原位置')
      }
      L.warn('notes', 'get-content: read failed', {
        status: 'error',
        error: String(err?.message ?? err)
      })
      return fail('READ_FAILED', '读取笔记文件失败')
    }
  })

  ipcMain.handle('notes:regenerate', async (_e, id: number) => {
    try {
      const note = getGeneratedNote(Number(id))
      if (!note) return fail('NOT_FOUND', '笔记记录不存在')
      if (note.source_conversation_ids.length === 0) {
        return fail('CONVERSATION_NOT_FOUND', '对话不存在或已被删除')
      }
      const result = await generateNote({
        conversationIds: note.source_conversation_ids,
        format: (note.format === 'brief' || note.format === 'folder' ? note.format : 'single') as
          GenerateRequest['format'],
        // Re-generate into the folder the note was written to, not the current setting.
        overrideFolder: note.local_folder,
        // TODO-006 §3: and into the SAME subdir — the topic slug the model returns
        // this time can differ from the recorded one (and `note_subdir_by_topic`
        // may have been toggled), which would otherwise leave the previous files
        // on disk referenced by nothing.
        overrideSubdir: note.rel_paths[0] ? dirname(note.rel_paths[0]) : '.',
        // TODO-013: 而且覆写 SAME FILE —— 模型这轮给出的文件名可以和上次不同，
        // 不钉住原文件名就会在旁边另存一个新文件，旧文件变成无主孤本。
        overrideRelPaths: [...note.rel_paths],
        // Plan §5 避免重复: update this history row instead of adding a second one.
        recordId: note.id,
        // Plan §12.4: same progress stream as a fresh generate.
        onProgress: notesOnProgress
      })
      return ok(result)
    } catch (err: any) {
      return notesFail(err)
    }
  })

  ipcMain.handle('notes:delete-record', async (_e, id: number) => {
    try {
      const note = getGeneratedNote(Number(id))
      if (!note) return fail('NOT_FOUND', '笔记记录不存在')
      deleteGeneratedNote(note.id)
      return ok(true)
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  // ─── Settings ─────────────────────────────────────

  ipcMain.handle('settings:get', async (_e, key: string) => {
    // Never return a decrypted secret to the renderer — mask secret keys.
    return ok(getSettingMasked(key))
  })

  ipcMain.handle('settings:set', async (_e, key: string, value: string) => {
    try {
      setSetting(key, value)

      // When auto_capture changes, notify the BrowserView preload
      if (key === 'auto_capture') {
        const doubaoView = (global as any).__doubaoView as BrowserView | null
        if (doubaoView && !doubaoView.webContents.isDestroyed()) {
          doubaoView.webContents.send('capture:set-auto', value === 'true')
        }
      }

      // Runtime log-level adjustment from the settings panel (contract §2) — takes effect this session.
      if (key === 'log_level') {
        L.configureLogLevel(value)
      }

      return ok(null)
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('settings:get-all', async () => {
    return ok(getAllSettings())
  })

  // Surface secret-storage health so the UI can warn the user when encryption
  // is inactive (plaintext at rest) or a saved secret is unrecoverable. (#1/#2/#5)
  ipcMain.handle('settings:secret-health', async () => {
    return ok(getSecretStorageHealth())
  })

  // ─── AI profiles (TODO-043) ────────────────────────────────────────────────
  // The settings AI configuration is profile-based: a named profile selects a
  // ZhiXia agent and carries model / BYOK / provider / base URL. API keys are
  // staged into KylinKeystore via `zhixia --secret-set` (built-in agent uses
  // DouXia's own CLI profile) — the renderer only ever sees `hasKey`, never a
  // key value. No raw provider HTTP path exists
  // here; connection testing is a real one-turn agent probe.

  // First access seeds one profile from the legacy single-provider setup and
  // stages its key into KylinKeystore (fail-closed: on failure the old
  // `ai_provider` / `ai_credentials` config is left fully intact).
  ipcMain.handle('settings:get-ai-profiles', async () => {
    try {
      const migration = await ensureAiProfilesMigrated()
      if (!migration.ok) {
        return fail('AI_MIGRATION_FAILED', migration.error || 'AI 配置迁移失败')
      }
      return ok(getAiProfiles())
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('settings:save-ai-profile', async (_e, draft: any, draftKey: string | null, confirmKeyOverwrite?: boolean) => {
    try {
      const result = await saveAiProfile(draft, draftKey, { confirmKeyOverwrite: !!confirmKeyOverwrite })
      if (!result.ok) {
        const code = result.needsKeyOverwriteConfirm ? 'AI_PROFILE_KEY_OVERWRITE' : 'AI_PROFILE_INVALID'
        return fail(code, result.error || '保存失败')
      }
      return ok(getAiProfiles())
    } catch (err: any) {
      return fail('AI_ERROR', err.message)
    }
  })

  ipcMain.handle('settings:switch-ai-profile', async (_e, name: string) => {
    try {
      const result = switchAiProfile(name)
      if (!result.ok) return fail('AI_PROFILE_INVALID', result.error || '切换失败')
      return ok(getAiProfiles())
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('settings:delete-ai-profile', async (_e, name: string) => {
    try {
      const result = deleteAiProfile(name)
      if (!result.ok) return fail('AI_PROFILE_INVALID', result.error || '删除失败')
      return ok(getAiProfiles())
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  // ZhiXia agent discovery for the settings UI. A discovery failure is
  // returned explicitly (ok:false + reason) — never a cached empty list —
  // so the UI can show "unavailable" instead of "no agents".
  ipcMain.handle('settings:zhixia-discover', async () => {
    try {
      return ok(await listZhixiaAgents())
    } catch (err: any) {
      return fail('AI_ERROR', err.message)
    }
  })

  ipcMain.handle('settings:zhixia-models', async (_e, agent: string) => {
    try {
      return ok(await listZhixiaModels(agent))
    } catch (err: any) {
      return fail('AI_ERROR', err.message)
    }
  })

  // Connection test = real one-turn agent probe. `--check-auth` alone is
  // never treated as the verdict; the renderer receives only
  // `{ success, message }` with fixed copy — diagnostics stay in the log.
  ipcMain.handle('settings:test-ai-connection', async (_e, draft: any, draftKey?: string) => {
    try {
      const result = await probeConnection(
        {
          agent: draft.agent,
          useByok: draft.useByok,
          provider: draft.provider,
          baseUrl: draft.baseUrl,
          model: draft.model
        },
        draftKey
      )
      return ok(result)
    } catch (err: any) {
      return fail('AI_ERROR', err.message)
    }
  })

  // ─── LianXia integration (Phase 1: config + device identity) ──────────────
  // Multi-vendor isolation: all LianXia behavior lives under src/main/lianxia/;
  // these handlers only bridge renderer → main. No secret value is returned
  // (config carries no secret; device identity is non-sensitive).

  ipcMain.handle('lianxia:get-config', async () => {
    try {
      return ok(resolveConfig({ get: getSetting }))
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('lianxia:get-device', async () => {
    // E2E never constructs an SDK session, so no keychain read can be triggered
    // from the settings/account UI (TODO-028).
    if (process.env.DOUXIA_E2E === '1') return ok(null)
    try {
      const cfg = resolveConfig({ get: getSetting })
      const device = await getDeviceFingerprint(cfg)
      if (!device) return ok(null)
      return ok({
        device_id: device.deviceSn,
        device_sn: device.deviceSn,
        os_type: osType(),
        fingerprint: device.fingerprint,
        storage_kind: device.storageKind,
      })
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // ─── LianXia Phase 2: registration + OAuth ────────────────────────────────
  // The SDK core owns tokens (keychain / core persistence); these handlers only
  // bridge renderer → main and cache non-secret display data. Every failure
  // degrades gracefully (returns the not-registered/cached state).
  const lianxiaStore = { getSetting, setSetting } as const

  // Manual first-launch anonymous registration (also fired automatically at startup).
  // A slider escalation surfaces the challenge in the renderer and retries the
  // SAME registration with the solved trajectory (Phase E).
  ipcMain.handle('lianxia:register-anonymous', async () => {
    try {
      const cfg = resolveConfig({ get: getSetting })
      const registered = await runWithSlider((solution) => registerAnonymousFlow(cfg, lianxiaStore, solution))
      return ok({ registered })
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // Read-only identity status for the 账号区. Never returns a token.
  ipcMain.handle('lianxia:oauth-status', async () => {
    try {
      const cfg = resolveConfig({ get: getSetting })
      return ok(await refreshProfile(cfg, lianxiaStore))
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // OAuth provider capability (TODO-021): which sign-in methods the server
  // actually has credentials for. Cached briefly by the facade (failures too);
  // a manual Retry (`refresh: true`) drops the cache so the answer reflects
  // the service right now. Never fails: transport issues come back as
  // `unreachable`, everything else as `unknown`.
  ipcMain.handle('lianxia:oauth-providers', async (_e, opts?: { refresh?: boolean }) => {
    try {
      const cfg = resolveConfig({ get: getSetting })
      if (opts && opts.refresh === true) resetOAuthProviderCache()
      return ok(await fetchOAuthProviders(cfg))
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // Start the OAuth sign-in round-trip (Phase E): fetch the authorize URL,
  // record the flow (state binding) and open the system browser. The server
  // redirects to `douxia://oauth/callback`, which the main process completes
  // (`open-url` / `second-instance`); the manual paste flow below stays as a
  // fallback for installs where the OS-level protocol registration failed.
  ipcMain.handle('lianxia:login', async (_e, provider: 'github' | 'wechat') => {
    try {
      if (!isOAuthProvider(provider)) return fail('VALIDATION_ERROR', '不支持的登录方式')
      const cfg = resolveConfig({ get: getSetting })
      const { url } = await beginOAuthFlow(provider, (p) => oauthAuthorizeUrl(cfg, p))
      await shell.openExternal(url)
      return ok({
        started: true,
        provider,
        message: '已在浏览器中打开授权页面，完成授权后将自动返回豆下。',
      })
    } catch (err: any) {
      // TODO-021: a server without provider credentials answers 503
      // oauth-not-configured — report it as a capability fact (fixed Chinese
      // wording rendered by the Account card) instead of a raw failure
      // detail. The provider then counts as unavailable in the card.
      if (isProviderNotConfiguredError(err)) {
        return ok({ started: false, providerUnavailable: true })
      }
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // Fetch the provider authorize URL; the renderer opens it in the system browser.
  ipcMain.handle('lianxia:oauth-authorize-url', async (_e, provider: 'github' | 'wechat') => {
    try {
      const cfg = resolveConfig({ get: getSetting })
      const url = await oauthAuthorizeUrl(cfg, provider)
      return ok({ authorizeUrl: url })
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // Exchange the OAuth callback code from the authorization flow.
  ipcMain.handle(
    'lianxia:oauth-callback',
    async (_e, provider: 'github' | 'wechat', code: string, state?: string) => {
      try {
        const cfg = resolveConfig({ get: getSetting })
        const profile = await oauthCallback(cfg, provider, code, state, lianxiaStore)
        return ok(profile)
      } catch (err: any) {
        return fail('LIANXIA_ERROR', err.message)
      }
    },
  )

  // Logout: revoke (best-effort) and clear the cached display profile.
  ipcMain.handle('lianxia:logout', async () => {
    try {
      const cfg = resolveConfig({ get: getSetting })
      await logout(cfg, lianxiaStore)
      return ok({ loggedOut: true })
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // Upgrade the anonymous (trial) identity to a full account, in place: the
  // server completes the anonymous row so the device binding, trial chain and
  // license stay attached; a contact collision is reported as `merged` (the
  // user then signs in with that account). Local validation runs first; a
  // slider escalation surfaces the challenge and retries the SAME attempt
  // with the solved trajectory (Phase E).
  ipcMain.handle('lianxia:upgrade-account', async (_e, input: unknown) => {
    try {
      const cfg = resolveConfig({ get: getSetting })
      return ok(await runWithSlider((solution) => upgradeAnonymousAccount(cfg, input, solution)))
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // Sign in with an existing account (TODO-023). `session.login` exchanges the
  // credentials for a JWT: it has no slider variant and consumes no anonymous
  // session, so this handler deliberately does NOT go through runWithSlider.
  ipcMain.handle('lianxia:password-login', async (_e, input: unknown) => {
    try {
      const cfg = resolveConfig({ get: getSetting })
      if (!cfg.enabled || !cfg.appId || !cfg.baseUrl) {
        return ok({ ok: false, message: '授权服务未启用，无法登录账号。' })
      }
      return ok(await signInWithPassword(cfg, input))
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // ─── LianXia Phase 3: license (SDK verify + offline cache + activation) ──
  // The license cache is a non-secret setting; the returned view carries no
  // signature or token. Refresh is best-effort; status reads are offline-only.
  const licensingStore = { get: getSetting, set: setSetting } as const

  // Offline license read (no network) for the 许可证 section + feature gate.
  ipcMain.handle('lianxia:license-status', async () => {
    try {
      return ok(currentLicenseView(licensingStore))
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // Bounded, renderer-safe device-identity diagnostic (TODO-047): no raw keychain
  // errors, PATH contents, credentials or key material ever cross IPC.
  ipcMain.handle('lianxia:device-identity-status', async () => {
    try {
      if (process.env.DOUXIA_E2E === '1') return ok({ available: true, reason: 'none' })
      const cfg = resolveConfig({ get: getSetting })
      return ok(await getDeviceIdentityStatus(cfg))
    } catch {
      return fail('LIANXIA_ERROR', '设备状态暂不可用')
    }
  })

  // Refresh the license from LianXia (best-effort; offline verdict/cache retained).
  // A slider escalation surfaces the challenge in the renderer and continues
  // the SAME trial check with the solved trajectory (Phase E).
  ipcMain.handle('lianxia:license-refresh', async () => {
    try {
      // E2E stays fully offline: no device identity, no keychain, no account API.
      if (process.env.DOUXIA_E2E === '1') return ok(currentLicenseView(licensingStore))
      const cfg = resolveConfig({ get: getSetting })
      return ok(await runWithSlider((solution) => refreshLicense(cfg, licensingStore, solution)))
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // Redeem an activation key code for a formal license (online).
  ipcMain.handle('lianxia:license-activate', async (_e, keyCode: string) => {
    // Activation is an online, credential-bound action; E2E must not perform it.
    if (process.env.DOUXIA_E2E === '1') return fail('LIANXIA_ERROR', '自动化测试模式下不执行激活')
    try {
      const cfg = resolveConfig({ get: getSetting })
      return ok(await activateLicense(cfg, licensingStore, keyCode))
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // ─── LianXia update lifecycle (Phase D D1 + Phase E) ──────────────────────
  // The SDK owns check (weekly cache → LianXia → GitHub redirect/fallback) and
  // the https-only checksum-gated download; this module owns install + restart.
  // `lastUpdate` / `pendingUpdatePath` live in the MAIN process — the renderer
  // never passes a path or version, it only asks to check/download/install.
  ipcMain.handle('lianxia:update-check', async () => {
    try {
      const cfg = resolveConfig({ get: getSetting })
      // Manual check: always force (L55) — bypass the SDK's weekly/no_update
      // cache so the answer reflects the server right now. The downgrade
      // guard inside checkForUpdate still applies.
      const result = await checkForUpdate(cfg, app.getVersion(), upgradePlatform(), { force: true })
      recordUpdate(result)
      return ok({ ok: true, result })
    } catch (err: any) {
      recordUpdate(null)
      return ok({ ok: false, error: err.message })
    }
  })

  // Stream the update package of the last check into <userData>/updates/.
  // Progress is pushed per chunk AND via the client's onUpdateAvailable-style
  // progress listeners; the verified path is kept main-side for the install.
  ipcMain.handle('lianxia:update-download', async () => {
    if (isUpdateDownloading()) return fail('BUSY', '更新包正在下载中，请稍候。')
    setUpdateDownloading(true)
    try {
      const last = getLastUpdate()
      if (!last || !last.downloadUrl) return fail('NOT_FOUND', '没有可下载的更新，请先检查更新。')
      const cfg = resolveConfig({ get: getSetting })
      const updatesDir = join(app.getPath('userData'), 'updates')
      mkdirSync(updatesDir, { recursive: true })
      const destPath = buildUpdateDestPath(last, updatesDir)
      const outcome = await downloadUpdate(cfg, last, destPath, (p) => {
        sendToMainWindow('lianxia:update-progress', p)
      })
      if (!outcome.ok) return fail('LIANXIA_ERROR', outcome.error)
      recordPendingUpdatePath(outcome.path)
      sendToMainWindow('lianxia:update-ready', { path: outcome.path, version: last.version })
      return ok({ ok: true, path: outcome.path, version: last.version })
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    } finally {
      setUpdateDownloading(false)
    }
  })

  // Install the verified package (platform-specific hand-off) and restart.
  ipcMain.handle('lianxia:update-install', async () => {
    try {
      const deps: InstallDeps = {
        platform: process.platform,
        spawn,
        showItemInFolder: (p) => shell.showItemInFolder(p),
        showMessageBox: (opts) => dialog.showMessageBox(opts as any),
        quit: () => app.quit(),
        relaunch: (opts) => app.relaunch(opts),
        appImagePath: process.env.APPIMAGE ?? '',
      }
      const outcome = await installUpdate(getPendingUpdatePath(), deps)
      if (!outcome.ok) return fail('LIANXIA_ERROR', outcome.error)
      return ok({ ok: true })
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // ─── LianXia slider challenge (Phase E) ───────────────────────────────────
  // The flow runs in the main process; these handlers surface the challenge
  // currently waiting for an answer and forward the user's response. The
  // solution payload is validated against the displayed challenge (token +
  // authoring width + bounds) before it reaches the SDK.
  ipcMain.handle('lianxia:slider-pending', async () => {
    try {
      const challenge = getDisplayedChallenge()
      if (!challenge) return ok({ pending: false })
      const rejection = getLastSliderRejection()
      return ok({
        pending: true,
        challenge,
        rejected: !!rejection,
        rejection,
      })
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  ipcMain.handle('lianxia:slider-solve', async (_e, solution: unknown) => {
    try {
      const accepted = resolveSlider(solution)
      return ok({ accepted })
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  ipcMain.handle('lianxia:slider-cancel', async () => {
    try {
      return ok({ cancelled: cancelSlider() })
    } catch (err: any) {
      return fail('LIANXIA_ERROR', err.message)
    }
  })

  // ─── Database Management ──────────────────────────

  ipcMain.handle('db:backup', async () => {
    try {
      const window = BrowserWindow.getFocusedWindow()
      const result = await dialog.showSaveDialog(window!, {
        title: '备份数据库',
        defaultPath: `douxia-backup-${new Date().toISOString().slice(0, 10)}.db`,
        filters: [{ name: 'SQLite Database', extensions: ['db'] }]
      })
      if (result.canceled || !result.filePath) return ok({ filePath: null })

      const srcPath = defaultDbPath()
      copyFileSync(srcPath, result.filePath)
      return ok({ filePath: result.filePath })
    } catch (err: any) {
      return fail('BACKUP_ERROR', err.message)
    }
  })

  ipcMain.handle('db:restore', async (_e, backupPath?: string) => {
    try {
      let srcPath = backupPath
      if (!srcPath) {
        const win = BrowserWindow.getFocusedWindow()
        const result = await dialog.showOpenDialog(win!, {
          title: '选择备份文件',
          filters: [{ name: 'SQLite Database', extensions: ['db', 'sqlite'] }],
          properties: ['openFile']
        })
        if (result.canceled || result.filePaths.length === 0) {
          return ok({ restored: false })
        }
        srcPath = result.filePaths[0]
      }
      const destPath = defaultDbPath()
      copyFileSync(srcPath, destPath)
      return ok({ restored: true, path: srcPath })
    } catch (err: any) {
      return fail('RESTORE_ERROR', err.message)
    }
  })

  ipcMain.handle('db:stats', async () => {
    try {
      return ok(getDbStats())
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('db:get-path', async () => {
    try {
      const customPath = getSetting('db_path')
      const defaultPath = defaultDbPath()
      return ok({ path: customPath || defaultPath, isCustom: !!customPath })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('db:set-path', async () => {
    try {
      const win = BrowserWindow.getFocusedWindow()
      const result = await dialog.showOpenDialog(win!, {
        title: '选择数据存储目录',
        properties: ['openDirectory']
      })
      if (result.canceled || result.filePaths.length === 0) {
        return ok({ changed: false })
      }
      const newDir = result.filePaths[0]
      const newPath = join(newDir, 'douxia.db')
      // Copy current db to new location
      const currentPath = getSetting('db_path') || defaultDbPath()
      if (existsSync(currentPath) && currentPath !== newPath) {
        copyFileSync(currentPath, newPath)
      }
      setSetting('db_path', newPath)
      return ok({ changed: true, path: newPath })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('db:restore-default-path', async () => {
    try {
      const customPath = getSetting('db_path')
      const defaultPath = defaultDbPath()
      // If a custom path was set, migrate the current db file back to the default location.
      // The DB runs in WAL mode, so checkpoint first to fold the -wal/-shm into the main
      // file before copying — otherwise committed-but-uncheckpointed transactions would be lost.
      if (customPath && customPath !== defaultPath && existsSync(customPath)) {
        try {
          getDb().prepare('PRAGMA wal_checkpoint(TRUNCATE)').run()
        } catch (e: any) {
          L.clogError('ipc', `[db] restore-default-path checkpoint failed: ${e.message}`)
        }
        const defaultDir = dirname(defaultPath)
        if (!existsSync(defaultDir)) mkdirSync(defaultDir, { recursive: true })
        copyFileSync(customPath, defaultPath)
      }
      setSetting('db_path', '')
      return ok({ changed: true, path: defaultPath })
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  // ─── AI ───────────────────────────────────────────

  // ─── LAN Sharing ──────────────────────────────────

  ipcMain.handle('share:start', async () => {
    try {
      const result = startShareServer()
      return ok(result)
    } catch (err: any) {
      return fail('SHARE_ERROR', err.message)
    }
  })

  ipcMain.handle('share:stop', async () => {
    try {
      stopShareServer()
      return ok({ stopped: true })
    } catch (err: any) {
      return fail('SHARE_ERROR', err.message)
    }
  })

  ipcMain.handle('share:status', async () => {
    return ok({ running: isShareServerRunning(), url: getShareUrl() })
  })

  // ─── AI (continued) ──────────────────────────────

  ipcMain.handle('ai:classify', async (_e, conversationIds: string[]) => {
    try {
      const convs = conversationIds.map((id) => {
        const conv = getConversation(id)
        if (!conv) return null
        const preview = conv.messages.map((m) => m.content).join(' ').slice(0, 300)
        return { id: conv.id, title: conv.title, preview }
      }).filter(Boolean) as any[]

      const results = await classifyConversations(convs)
      return ok({ results })
    } catch (err: any) {
      if (err.message === 'AI_NOT_CONFIGURED') {
        return fail('AI_NOT_CONFIGURED', '请先在设置中配置 AI 服务')
      }
      return fail('AI_ERROR', err.message)
    }
  })

  ipcMain.handle('ai:summarize', async (_e, conversationId: string) => {
    try {
      const conv = getConversation(conversationId)
      if (!conv) return fail('NOT_FOUND', 'Conversation not found')

      const summary = await summarizeConversation(conv.messages)
      // Persist summary to database
      updateConversationSummary(conversationId, summary)
      return ok({ summary })
    } catch (err: any) {
      if (err.message === 'AI_NOT_CONFIGURED') {
        return fail('AI_NOT_CONFIGURED', '请先在设置中配置 AI 服务')
      }
      return fail('AI_ERROR', err.message)
    }
  })

  ipcMain.handle('ai:suggest-cleanup', async () => {
    try {
      const result = listConversations({ page: 1, pageSize: 500, status: 'active' })
      const convs = result.items.map((c) => ({
        id: c.id,
        title: c.title,
        messageCount: c.message_count,
        createdAt: c.created_at
      }))

      const aiResults = await suggestCleanup(convs)

      // AI returns flat array: [{id, reason, score}]
      // Transform to grouped suggestions with conversation details
      const suggestions = aiResults.map((item) => {
        const conv = result.items.find((c) => c.id === item.id)
        return {
          action: 'delete',
          conversation_ids: [item.id],
          reason: item.reason,
          score: item.score,
          conversations: [{
            id: item.id,
            title: conv?.title || item.id,
            message_count: conv?.message_count || 0,
            vendor: conv?.vendor || null,
            vendor_id: conv?.vendor_id || null
          }]
        }
      })

      return ok({ suggestions })
    } catch (err: any) {
      if (err.message === 'AI_NOT_CONFIGURED') {
        return fail('AI_NOT_CONFIGURED', '请先在设置中配置 AI 服务')
      }
      return fail('AI_ERROR', err.message)
    }
  })

  ipcMain.handle('ai:extract-knowledge', async (_e, conversationIds: string[]) => {
    try {
      const convs = conversationIds.map((id) => {
        const conv = getConversation(id)
        if (!conv) return null
        return {
          title: conv.title,
          messages: conv.messages.map((m) => ({ role: m.role, content: m.content }))
        }
      }).filter(Boolean) as any[]

      const result = await extractKnowledge(convs)
      const card = createKnowledgeCard(result.title, result.content, conversationIds)
      return ok(card)
    } catch (err: any) {
      if (err.message === 'AI_NOT_CONFIGURED') {
        return fail('AI_NOT_CONFIGURED', '请先在设置中配置 AI 服务')
      }
      return fail('AI_ERROR', err.message)
    }
  })

  ipcMain.handle('ai:cluster', async () => {
    try {
      const allConvs = listConversations({ status: 'active', page: 1, pageSize: 200 })
      const convs = allConvs.items.map((c) => {
        const detail = getConversation(c.id)
        const preview = detail
          ? detail.messages.map((m) => m.content).join(' ').slice(0, 200)
          : c.title
        return { id: c.id, title: c.title, preview }
      })

      if (convs.length === 0) return ok({ clusters: [] })
      const clusters = await clusterTopics(convs)
      return ok({ clusters })
    } catch (err: any) {
      if (err.message === 'AI_NOT_CONFIGURED') {
        return fail('AI_NOT_CONFIGURED', '请先在设置中配置 AI 服务')
      }
      return fail('AI_ERROR', err.message)
    }
  })

  // ─── Prompt Templates ──────────────────────────────────

  // Prompt display names for the UI
  const PROMPT_NAMES: Record<string, string> = {
    classify: 'AI 分类',
    summarize: 'AI 摘要',
    cleanup: '智能清理',
    extract_knowledge: '知识提炼',
    cluster: '主题聚合'
  }

  // Prompt descriptions for the UI
  const PROMPT_DESCRIPTIONS: Record<string, string> = {
    classify: '根据对话标题和内容，为对话推荐分类标签',
    summarize: '根据对话内容生成简短的中文摘要',
    cleanup: '分析对话列表，推荐可以清理的低价值对话',
    extract_knowledge: '从多个相关对话中提炼结构化的知识笔记',
    cluster: '将对话按主题聚类分组'
  }

  ipcMain.handle('prompts:list', async () => {
    try {
      const rows = listPromptTemplates()
      // Build result for all known prompt keys, using DB value or null (UI falls back to default)
      const result = Object.entries(PROMPT_NAMES).map(([key, name]) => {
        const row = rows.find(r => r.key === key)
        return {
          key,
          name,
          description: PROMPT_DESCRIPTIONS[key] || '',
          prompt: row ? row.prompt : getPrompt(key),
          isModified: !!row,
          updated_at: row?.updated_at || null
        }
      })
      return ok(result)
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('prompts:update', async (_e, key: string, prompt: string) => {
    try {
      updatePromptTemplate(key, prompt)
      return ok(null)
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  ipcMain.handle('prompts:reset', async (_e, key: string) => {
    try {
      resetPromptTemplate(key)
      return ok(null)
    } catch (err: any) {
      return fail('DB_ERROR', err.message)
    }
  })

  // ─── Feedback ────────────────────────────────────────

  ipcMain.handle('feedback:open', async () => {
    try {
      // Get or create persistent device ID
      let deviceId = getSetting('feedback_device_id')
      if (!deviceId) {
        const hostname = os.hostname()
        const networkInterfaces = os.networkInterfaces()
        let macAddr = ''
        for (const iface of Object.values(networkInterfaces)) {
          if (iface) {
            for (const addr of iface) {
              if (addr.mac && addr.mac !== '00:00:00:00:00:00') {
                macAddr = addr.mac.replace(/:/g, '')
                break
              }
            }
          }
          if (macAddr) break
        }
        // Hash hostname + MAC to avoid collecting PII — deterministic fingerprint only
        const raw = `${hostname}-${macAddr}`
        deviceId = createHash('sha256').update(raw).digest('hex').slice(0, 16)
        setSetting('feedback_device_id', deviceId)
      }

      // Determine OS type
      const platformMap: Record<string, string> = {
        win32: 'Windows',
        darwin: 'macOS',
        linux: 'Linux',
        android: 'Android',
        ios: 'iOS'
      }
      const osType = platformMap[process.platform] || 'Unknown'

      // Generate feedback ID
      const feedbackId = uuidv4()

      // Build tally.so URL
      const baseUrl = 'https://tally.so/r/6846Xk'
      const params = new URLSearchParams({
        device_id: deviceId,
        os_type: osType,
        app_type: 'desktop',
        app_name: 'DouXia-App',
        feedback_id: feedbackId
      })
      const url = `${baseUrl}?${params.toString()}`

      // Open in an in-app window (not external browser)
      const feedbackWindow = new BrowserWindow({
        width: 620,
        height: 720,
        title: 'Feedback',
        show: false,
        center: true,
        webPreferences: {
          nodeIntegration: false,
          contextIsolation: true
        }
      })

      // Force-close on user request, even if tally.so form has beforeunload handlers
      feedbackWindow.on('close', () => {
        feedbackWindow.destroy()
      })

      feedbackWindow.loadURL(url)
      feedbackWindow.once('ready-to-show', () => {
        // E2E must never pop a window on the desktop (TODO-027).
        if (process.env.DOUXIA_E2E !== '1') feedbackWindow.show()
      })

      // Auto-close when user finishes submitting (tally.so redirects to a confirmation page)
      const handleNavigation = (_e: any, navUrl: string) => {
        if (navUrl !== url && navUrl.includes('tally.so') && !feedbackWindow.isDestroyed()) {
          feedbackWindow.destroy()
        }
      }
      feedbackWindow.webContents.on('will-navigate', handleNavigation)
      feedbackWindow.webContents.on('did-navigate', handleNavigation)

      return ok({ url })
    } catch (err: any) {
      return fail('FEEDBACK_ERROR', err.message)
    }
  })
}
