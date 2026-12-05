import * as L from "../shared/logger";
import { app, shell, BrowserWindow, BrowserView, Menu, nativeImage } from 'electron'
import { mkdirSync } from 'fs'
import { join, resolve } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { initDatabase, closeDatabase, runCleanup, getSetting, setSetting, getAllSettings } from './database'
import { registerIpcHandlers } from './ipc'
// Imported for its side effect (registerSchemesAsPrivileged runs before ready)
// and to serve imported attachments to the renderer (TODO-001).
import { registerAttachmentProtocolHandler } from './attachments'
import { getEngine } from './engines/registry'
import { vendorViewStates } from './vendor-view-state'
import { logDir as resolveLogDir } from './paths'
import { resolveConfig } from './lianxia/config'
import {
  registerAnonymousFlow,
  refreshLicense,
  refreshProfile,
  oauthCallback as authOauthCallback,
  checkForUpdate,
  upgradePlatform,
  OAUTH_CALLBACK_PROTOCOL,
  isOAuthCallbackUrl,
  completeOAuthCallback,
  configureSliderBridge,
  runWithSlider,
  startUpdateCheckLoop,
  recordUpdate,
  type AuthStore,
} from './lianxia'

// TODO-039: a dev launch runs the stock Electron binary, whose default app name
// would surface as "Electron" in the macOS Dock and menu bar. Pin the official
// name before any path, lock or window setup; userData is still set explicitly
// below, so this changes the visible identity only.
app.setName('DouXia')

// E2E silent mode (TODO-027): every Playwright spec injects DOUXIA_E2E=1. The
// app then never shows or focuses a window, so automated runs do not steal the
// desktop from the user. Production launches leave this unset and are unchanged.
const isE2E = process.env.DOUXIA_E2E === '1'
if (isE2E && process.platform === 'darwin' && app.dock) {
  // `accessory` keeps windows constructible while removing the Dock icon / menu
  // bar and stopping macOS from activating the app. `prohibited` cannot create
  // windows, so it must not be used here. The local debugging escape hatch shows
  // a real window, so it needs the regular policy back.
  app.setActivationPolicy(process.env.DOUXIA_E2E_SHOW_WINDOW === '1' ? 'regular' : 'accessory')
}

let mainWindow: BrowserWindow | null = null
let doubaoView: BrowserView | null = null
const vendorViews = new Map<string, BrowserView>()

/** The main window when it exists and can receive IPC events. */
function activeMainWindow(): BrowserWindow | null {
  const win = mainWindow ?? ((global as any).__mainWindow as BrowserWindow | null)
  return win && !win.isDestroyed() ? win : null
}

/** Fire-and-forget push to the renderer (update notices, status changes). */
function sendToMainWindow(channel: string, payload: unknown): void {
  const win = activeMainWindow()
  if (!win) return
  try {
    win.webContents.send(channel, payload)
  } catch (e) {
    L.warn('main', `[main] push to renderer failed: ${channel}`, {
      error: e instanceof Error ? e.message : String(e),
    })
  }
}

// TODO-036: push every load-state transition to the placeholder UI.
vendorViewStates.setOnChange((snapshot) => {
  sendToMainWindow('vendor:view-state-changed', snapshot)
})

/** Normalise an Electron loadURL rejection into the IPC error fields. */
function vendorLoadError(err: unknown): { code: number; description: string } {
  const e = err as { errno?: number; code?: string | number; message?: string } | null
  const code = typeof e?.errno === 'number'
    ? e.errno
    : typeof e?.code === 'number' ? e.code : -1
  const description = (typeof e?.code === 'string' && e.code) || e?.message || String(err)
  return { code, description }
}

/**
 * Resolve when the main window can receive events, or after `timeoutMs`.
 * Polls instead of hooking `did-finish-load` so it also covers a window that
 * is created (or recreated) while the wait is in flight.
 */
function waitForMainWindowReady(timeoutMs: number): Promise<boolean> {
  const started = Date.now()
  return new Promise((resolveReady) => {
    const tick = (): void => {
      const win = activeMainWindow()
      if (win && !win.webContents.isLoading()) return resolveReady(true)
      if (Date.now() - started >= timeoutMs) return resolveReady(false)
      setTimeout(tick, 250)
    }
    tick()
  })
}

// ─── Slider bridge (Phase E) ──────────────────────────────────────
// The challenge UI lives in the renderer; the flow runs here. The bridge
// parks a challenge when the window is not ready yet and exposes it via
// `lianxia:slider-pending`, so a startup-time escalation is never lost.
configureSliderBridge({
  getWindow: () => activeMainWindow(),
  waitForWindowReady: waitForMainWindowReady,
})

// ─── OAuth deep link (Phase E): douxia://oauth/callback ──────────
async function handleOAuthCallback(url: string): Promise<void> {
  try {
    const cfg = resolveConfig({ get: getSetting })
    if (!cfg) {
      L.warn('main', '[main] OAuth callback ignored: lianxia not provisioned')
      return
    }
    const store: AuthStore = { getSetting, setSetting }
    // The state/provider validation lives in oauth-callback.ts; the code
    // exchange + profile caching reuses the same auth path as the manual
    // paste flow, so both entries produce identical state.
    await completeOAuthCallback(url, {
      oauthCallback: (provider, code, state) => authOauthCallback(cfg, provider, code, state, store),
    })
    await refreshProfile(cfg, store)
    sendToMainWindow('lianxia:status-changed', { reason: 'oauth-callback' })
  } catch (e) {
    L.warn('main', '[main] OAuth callback failed', {
      error: e instanceof Error ? e.message : String(e),
    })
    sendToMainWindow('lianxia:status-changed', { reason: 'oauth-callback-failed' })
  }
}

// ─── Single instance + deep-link delivery ─────────────────────────
// The OAuth redirect lands in whatever instance the OS picks; a second
// launch must hand its argv to the running one and exit, so the callback
// completes in the instance that holds the session.
// E2E with its own profile (scratch or fallback temp) must never lose the lock
// to a leftover test instance (that would silently exit and fail the next spec).
// The explicit '' opt-out keeps the real profile and therefore the real lock.
const usesRealProfile = isE2E && process.env.DOUXIA_E2E_USER_DATA === ''
const gotTheLock = isE2E && !usesRealProfile ? true : app.requestSingleInstanceLock()
if (!gotTheLock) {
  app.exit(0)
} else {
  app.on('second-instance', (_e, argv) => {
    const url = argv.find((a) => isOAuthCallbackUrl(a))
    if (url) void handleOAuthCallback(url)
    // Standard UX: focus the existing window. E2E must not take focus.
    if (isE2E) return
    const win = activeMainWindow()
    if (win) {
      if (win.isMinimized()) win.restore()
      win.focus()
    }
  })
  // macOS: the OS opens the URL in the running instance directly.
  app.on('open-url', (event, url) => {
    event.preventDefault()
    if (isOAuthCallbackUrl(url)) void handleOAuthCallback(url)
  })
}

/**
 * Lazy-create a BrowserView for the given vendor.
 * If already created, return the existing one.
 */
function getOrCreateVendorView(vendorName: string): BrowserView | null {
  if (vendorViews.has(vendorName)) return vendorViews.get(vendorName)!

  const engine = getEngine(vendorName)
  if (!engine || !mainWindow) return null

  const preloadPath = join(__dirname, `../preload/${engine.preloadScript}`)
  const view = new BrowserView({
    webPreferences: {
      preload: preloadPath,
      // yuanbao requires sandbox:true to prevent Chromium render process crashes
      // caused by React hydration mismatches in Next.js conversation pages.
      // doubao uses sandbox:false for full Node.js access in its preload.
      sandbox: vendorName === 'yuanbao',
      // A vendor view detached from the window counts as occluded; keep its
      // renderer fully scheduled, otherwise in-page timers get clamped and the
      // group scrape / sidebar scan never returns inside its budget while the
      // user is talking to the assistant (TODO-029, same rationale as the
      // hidden E2E window below).
      backgroundThrottling: false
    }
  })

  vendorViews.set(vendorName, view)

  // Keep backward compat
  if (vendorName === 'doubao') {
    doubaoView = view
    ;(global as any).__doubaoView = view
  }

  // Load URL but don't add to window — caller controls visibility.
  // TODO-036: the attempt token makes a stale failure (ERR_ABORTED from the load
  // that an explicit retry superseded) unable to poison the new attempt.
  const loadAttempt = vendorViewStates.begin(vendorName, engine.homeUrl)
  // loadURL rejects on failed/aborted navigation (ERR_ABORTED etc.); without a
  // catch this becomes an unhandled rejection which Electron may crash on.
  view.webContents.loadURL(engine.homeUrl).catch((err) => {
    L.clogWarn("main", `[main] loadURL failed for ${vendorName}:`, err)
    const { code, description } = vendorLoadError(err)
    vendorViewStates.markFailed(vendorName, engine.homeUrl, code, description, loadAttempt)
  })

  view.webContents.on('did-fail-load', (_e, code, desc, validatedUrl, isMainFrame) => {
    if (!isMainFrame) return
    L.clog("main", `[main] BrowserView load failed for ${vendorName}: ${code} ${desc}`)
    vendorViewStates.markFailed(
      vendorName,
      validatedUrl || engine.homeUrl,
      code,
      desc,
      loadAttempt,
    )
  })

  // Track pending navigation URL for crash recovery
  let pendingNavUrl = ''
  let crashCount = 0
  let lastCrashUrl = ''
  const crashedUrls = new Set<string>()

  view.webContents.on('render-process-gone', (_e, details) => {
    L.clog("main", `[main] BrowserView render process gone: ${vendorName} reason=${details.reason} exitCode=${details.exitCode}`)
    if (details.reason === 'crashed') {
      const currentUrl = pendingNavUrl || view.webContents.getURL() || engine.homeUrl
      // Track this URL as crashed
      crashedUrls.add(currentUrl)
      if (currentUrl === lastCrashUrl) {
        crashCount++
      } else {
        crashCount = 1
        lastCrashUrl = currentUrl
      }
      if (crashCount >= 2) {
        L.clog("main", `[main] BrowserView repeated crash on ${currentUrl}, falling back to homepage`)
        crashCount = 0
        lastCrashUrl = ''
        setTimeout(() => {
          if (!view.webContents.isDestroyed()) {
            view.webContents.loadURL(engine.homeUrl)
          }
        }, 1000)
      } else {
        L.clog("main", `[main] BrowserView crash recovery (${crashCount}/2): reloading ${vendorName} -> ${currentUrl}`)
        setTimeout(() => {
          if (!view.webContents.isDestroyed()) {
            view.webContents.loadURL(currentUrl)
          }
        }, 1000)
      }
    }
  })

  view.webContents.on('console-message', (event) => {
    // Page/preload console is now captured via the logger forwarder (IPC `log:forward`)
    // with full envelope — a stringified re-log here would duplicate and de-structure it.
    const message = (event as { message: string }).message
    if (message && message.includes('[vendor-page]')) {
      L.clog("main", `[main] ${message}`)
    }
  })

  // Intercept navigation to crashed URLs — redirect to homepage instead
  view.webContents.on('will-navigate', (e, url) => {
    if (crashedUrls.has(url)) {
      L.clog("main", `[main] BrowserView blocking crashed URL: ${vendorName} -> ${url}, redirecting to homepage`)
      e.preventDefault()
      view.webContents.loadURL(engine.homeUrl)
    }
  })

  view.webContents.on('did-start-navigation', (_e, url, _isInPlace, isMainFrame) => {
    if (isMainFrame) {
      L.clog("main", `[main] BrowserView navigating: ${vendorName} -> ${url}`)
      pendingNavUrl = url
    }
  })

  view.webContents.on('did-navigate-in-page', (_e, url, isMainFrame) => {
    if (isMainFrame) {
      L.clog("main", `[main] BrowserView in-page nav: ${vendorName} -> ${url}`)
      pendingNavUrl = url
    }
  })

  // Prevent new windows — keep navigation inside the BrowserView
  view.webContents.setWindowOpenHandler((details) => {
    L.clog("main", `[main] BrowserView new-window blocked: ${vendorName} -> ${details.url}`)
    return { action: 'deny' }
  })

  // Auto-capture for all vendors
  view.webContents.on('did-finish-load', () => {
    const loadedUrl = view.webContents.getURL()
    L.clog("main", `[main] BrowserView loaded for ${vendorName}: ${loadedUrl}`)
    // TODO-036: only a completed main-frame load makes the cached view safe to
    // attach. Mark against the attempted (home) URL, not a redirect target.
    vendorViewStates.markReady(vendorName, engine.homeUrl, loadAttempt)
    // Reset crash tracking on successful homepage load
    if (loadedUrl.startsWith(engine.homeUrl)) {
      crashCount = 0
      lastCrashUrl = ''
      crashedUrls.clear()
    }
    const autoEnabled = getSetting('auto_capture') === 'true'
    if (autoEnabled) {
      view.webContents.send('capture:set-auto', true)
    }
  })

  L.clog("main", `[main] Created BrowserView for ${vendorName} (${engine.homeUrl})`)
  return view
}

// Expose for IPC handlers
;(global as any).__getOrCreateVendorView = getOrCreateVendorView

function createWindow(): void {
  // Resolve icon path for both dev and packaged builds
  const iconPath = is.dev
    ? join(__dirname, '../../resources/icon.png')
    : join(process.resourcesPath, 'resources/icon.png')
  const appIcon = nativeImage.createFromPath(iconPath)

  mainWindow = new BrowserWindow({
    width: 1280,
    height: 800,
    minWidth: 960,
    minHeight: 600,
    show: false,
    title: '豆匣',
    icon: appIcon,
    webPreferences: {
      preload: join(__dirname, '../preload/index.js'),
      sandbox: false,
      // Handbook §2.5 rule: explicit, not default-relied-upon. The renderer
      // talks to the main process only through the single preload
      // contextBridge; keep that contract enforced in writing.
      contextIsolation: true,
      nodeIntegration: false,
      // A hidden E2E window is treated as occluded; keep its renderer fully
      // scheduled so Playwright's evaluate/DOM calls never stall (TODO-027).
      ...(isE2E ? { backgroundThrottling: false } : {})
    }
  })

  mainWindow.setMaxListeners(20)

  mainWindow.on('ready-to-show', () => {
    if (isE2E) {
      // Silent by default; DOUXIA_E2E_SHOW_WINDOW=1 is a local debugging escape
      // hatch only (CI must not set it). showInactive keeps the window visible
      // without activating it.
      if (process.env.DOUXIA_E2E_SHOW_WINDOW === '1') mainWindow!.showInactive()
      return
    }
    mainWindow!.show()
  })

  mainWindow.webContents.setWindowOpenHandler((details) => {
    shell.openExternal(details.url)
    return { action: 'deny' }
  })

  if (is.dev && process.env['ELECTRON_RENDERER_URL']) {
    mainWindow.loadURL(process.env['ELECTRON_RENDERER_URL'])
  } else {
    mainWindow.loadFile(join(__dirname, '../renderer/index.html'))
  }

  // Main window load diagnostics (new-style console-message event API)
  mainWindow.webContents.on('did-finish-load', () => {
    L.info('main', '[main] mainWindow did-finish-load')
  })
  mainWindow.webContents.on('did-fail-load', (_e, code, desc) => {
    L.error('main', `[main] mainWindow did-fail-load code=${code} desc=${desc}`)
  })
  mainWindow.webContents.on('render-process-gone', (_e, details) => {
    L.error('main', `[main] mainWindow render-process-gone reason=${details.reason} exitCode=${details.exitCode}`)
  })

  // Lazy-create only the last-used vendor's BrowserView (or none if first launch)
  const lastVendor = getSetting('active_vendor')
  if (lastVendor) {
    getOrCreateVendorView(lastVendor)
  }

  // Store vendor views map for IPC handlers
  ;(global as any).__vendorViews = vendorViews
  ;(global as any).__mainWindow = mainWindow

  // Resize BrowserView when window resizes
  const SIDEBAR_WIDTH = 180
  const TAB_BAR_HEIGHT = 48
  mainWindow.on('resize', () => {
    const [width, height] = mainWindow!.getContentSize()
    for (const view of vendorViews.values()) {
      if (mainWindow!.getBrowserViews().includes(view)) {
        view.setBounds({ x: SIDEBAR_WIDTH, y: TAB_BAR_HEIGHT, width: width - SIDEBAR_WIDTH, height: height - TAB_BAR_HEIGHT })
      }
    }
  })

  // Run cleanup for expired deleted conversations every hour
  setInterval(() => {
    runCleanup()
  }, 60 * 60 * 1000)
}

// Ensure userData is always %APPDATA%/douxia/ regardless of how we launch
// (running `electron out/main/index.js` defaults to "Electron" app name).
// E2E uses a scratch dir so specs never touch real app data; the dir must exist
// before the database opens. `DOUXIA_E2E_USER_DATA=''` explicitly keeps the
// real profile (live-account specs); an unset value falls back to a stable
// temp dir instead of ever writing the developer's real app data.
const e2eUserData = process.env.DOUXIA_E2E_USER_DATA
const realUserDataDir = join(app.getPath('appData'), 'douxia')
if (isE2E && e2eUserData !== '') {
  const dir = e2eUserData || join(app.getPath('temp'), 'douxia-e2e-userdata')
  mkdirSync(dir, { recursive: true })
  app.setPath('userData', dir)
} else {
  app.setPath('userData', realUserDataDir)
}

/** Resolve the effective log level: env > persisted setting > default (dev=DEBUG, prod=INFO). */
function resolveLogLevel(): string {
  const env = process.env.DOUXIA_LOG_LEVEL?.toUpperCase()
  if (env && ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR'].includes(env)) return env
  const setting = getSetting('log_level')
  if (setting && ['TRACE', 'DEBUG', 'INFO', 'WARN', 'ERROR'].includes(setting)) return setting
  return is.dev ? 'DEBUG' : 'INFO'
}

app.whenReady().then(async () => {
  electronApp.setAppUserModelId('com.douxia.app')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  initDatabase()
  // L0 file sink (pino-roll rotating JSON) — awaited so the first log lines hit disk (contract §4).
  const logDir = resolveLogDir()
  await L.initLogger({ logDir, level: resolveLogLevel() })
  // Sink self-check (contract §6.6): a broken file sink must be visible on
  // startup, not only as dropped records later. Without this, a failed sink
  // silently degrades to console-only logging and post-mortem debugging has no
  // file to read (TODO-004).
  const sink = L.getSinkStatus()
  if (!sink.ready) {
    L.error('main', 'log file sink unavailable — records will not be persisted', {
      log_dir: logDir,
      sink_failed: sink.failed,
    })
  }
  // Startup baseline log (contract §4): version, build info, runtime, mode, config sources — no secret values.
  L.info('main', 'app startup baseline', {
    version: app.getVersion(),
    platform: `${process.platform}/${process.arch}`,
    runtime: `electron ${process.versions.electron} / node ${process.versions.node}`,
    mode: is.dev ? 'dev' : 'release',
    log_level: L.getLogLevel(),
    log_sink_ready: sink.ready,
    config_sources: Object.keys(getAllSettings()),
  })
  registerIpcHandlers()
  registerAttachmentProtocolHandler()
  Menu.setApplicationMenu(null)
  createWindow()

  // OAuth deep link (Phase E): register `douxia://oauth/callback` so the
  // system browser can hand the redirect back to this app. Packaged builds
  // also declare the scheme in electron-builder.yml `protocols`; the runtime
  // registration covers dev runs. Windows dev needs the electron binary args
  // so the registration points at this project, not a bare Electron install.
  try {
    const args: string[] = []
    if (process.platform === 'win32' && !app.isPackaged && process.argv[1]) {
      args.push(resolve(process.argv[1]))
    }
    const configured = app.setAsDefaultProtocolClient(OAUTH_CALLBACK_PROTOCOL, process.execPath, args)
    L.info('main', '[main] OAuth callback protocol registered', { configured })
  } catch (e) {
    L.warn('main', '[main] OAuth callback protocol registration failed', {
      error: e instanceof Error ? e.message : String(e),
    })
  }
  // Cold start with the deep link (first launch via the redirect): argv scan.
  const coldCallback = process.argv.find((a) => isOAuthCallbackUrl(a))
  if (coldCallback) void handleOAuthCallback(coldCallback)

  // Startup identity + license (Phase 2/3, slider escalation via Phase E).
  // Fire-and-forget: any failure degrades silently (offline / unprovisioned)
  // and never blocks startup. A slider escalation surfaces the challenge and
  // retries the SAME call with the solved trajectory.
  const cfg = resolveConfig({ get: getSetting })
  // E2E silent mode: the startup identity + license chain must be skipped, otherwise
  // an unprovisioned run can open the slider-challenge window, which both steals
  // focus and is picked up as the "first window" by Playwright (breaking every
  // spec). Credential isolation itself is TODO-028; this guard only keeps E2E
  // windowless. Production keeps the full chain below.
  if (!isE2E) {
    const lianxiaStore = { getSetting, setSetting } as const
    runWithSlider((solution) => registerAnonymousFlow(cfg, lianxiaStore, solution))
      .then((registered) => {
        // Refresh the license after registration so the trial entitlement is
        // cached at first launch. Best-effort — the SDK falls back to its own
        // offline verdict and never blocks startup.
        if (!registered) return null
        return runWithSlider((solution) => refreshLicense(cfg, { get: getSetting, set: setSetting }, solution))
      })
      .then((view) => {
        if (view) sendToMainWindow('lianxia:status-changed', { reason: 'startup-license' })
      })
      .catch(() => {
        /* registration/refresh already degrade internally; never throw into startup */
      })

    // Background update check (Phase E): a quiet probe ~10 s after readiness,
    // then every 24 h in-process; the SDK's weekly file cache bounds the actual
    // network hit to weekly. Discovered updates are pushed to the renderer,
    // which owns the notice UI and the in-app download + install.
    startUpdateCheckLoop({
      probe: async () => {
        const result = await checkForUpdate(cfg, app.getVersion(), upgradePlatform())
        recordUpdate(result)
        return result?.action === 'optional' ? result : null
      },
      notify: (update) => sendToMainWindow('lianxia:update-available', update),
      log: { info: (msg, fields) => L.info('main', msg, fields), warn: (msg, fields) => L.warn('main', msg, fields) },
    })
  }

  // Set macOS dock icon (in dev mode the app bundle doesn't have one).
  // Silent E2E runs as an accessory app (no Dock icon); the debug window mode
  // restores the regular policy, so it keeps the branded icon.
  if ((!isE2E || process.env.DOUXIA_E2E_SHOW_WINDOW === '1') && process.platform === 'darwin' && app.dock) {
    const dockIconPath = is.dev
      ? join(__dirname, '../../resources/icon.png')
      : join(process.resourcesPath, 'resources/icon.png')
    app.dock.setIcon(nativeImage.createFromPath(dockIconPath))
  }

  app.on('activate', () => {
    // E2E never reactivates (re)creating a window on macOS activation.
    if (isE2E) return
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  closeDatabase()
  app.quit()
})

export { mainWindow, doubaoView, vendorViews }
