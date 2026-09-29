import * as L from "../shared/logger";
import { app, shell, BrowserWindow, BrowserView, Menu, nativeImage } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { initDatabase, closeDatabase, runCleanup, getSetting, setSetting, getAllSettings } from './database'
import { registerIpcHandlers } from './ipc'
// Imported for its side effect (registerSchemesAsPrivileged runs before ready)
// and to serve imported attachments to the renderer (TODO-001).
import { registerAttachmentProtocolHandler } from './attachments'
import { getEngine } from './engines/registry'
import { logDir as resolveLogDir } from './paths'
import * as os from 'os'
import { resolveConfig } from './lianxia/config'
import { getOrCreateDevice } from './lianxia/dispath'
import { createClient, registerAnonymousFlow, refreshLicense, attachStoredToken } from './lianxia'

let mainWindow: BrowserWindow | null = null
let doubaoView: BrowserView | null = null
const vendorViews = new Map<string, BrowserView>()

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
      sandbox: vendorName === 'yuanbao'
    }
  })

  vendorViews.set(vendorName, view)

  // Keep backward compat
  if (vendorName === 'doubao') {
    doubaoView = view
    ;(global as any).__doubaoView = view
  }

  // Load URL but don't add to window — caller controls visibility
  // loadURL rejects on failed/aborted navigation (ERR_ABORTED etc.); without a
  // catch this becomes an unhandled rejection which Electron may crash on.
  view.webContents.loadURL(engine.homeUrl).catch((err) => {
    L.clogWarn("main", `[main] loadURL failed for ${vendorName}:`, err)
  })

  view.webContents.on('did-fail-load', (_e, code, desc) => {
    L.clog("main", `[main] BrowserView load failed for ${vendorName}: ${code} ${desc}`)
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
      sandbox: false
    }
  })

  mainWindow.setMaxListeners(20)

  mainWindow.on('ready-to-show', () => {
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
// (running `electron out/main/index.js` defaults to "Electron" app name)
app.setPath('userData', join(app.getPath('appData'), 'douxia'))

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

  // First-launch anonymous registration (Phase 2). Fire-and-forget: any failure
  // degrades silently (offline / unprovisioned) and never blocks startup.
  const lianxiaStore = { getSetting, setSetting, getSecret: getSetting, setSecret: setSetting } as const
  registerAnonymousFlow(
    createClient(resolveConfig({ get: getSetting })),
    getOrCreateDevice({ get: getSetting, set: setSetting }, os.platform(), os.hostname()),
    lianxiaStore,
  )
    .then(() => {
      // Phase 3: refresh the license + CRL after registration so the trial
      // entitlement is cached at first launch. Best-effort — failures keep the
      // offline cache and never block startup.
      const cfg = resolveConfig({ get: getSetting })
      const client = createClient(cfg)
      const attach = (c: NonNullable<ReturnType<typeof createClient>>) => {
        // Re-read the persisted anonymous/OAuth token to bind to the client.
        void attachStoredToken(c, lianxiaStore)
      }
      return refreshLicense(
        client,
        { get: getSetting, set: setSetting },
        getOrCreateDevice({ get: getSetting, set: setSetting }, os.platform(), os.hostname()),
        cfg.appId,
        cfg.publicKeyHex,
        attach,
      )
    })
    .catch(() => {
      /* registration/refresh already degrade internally; never throw into startup */
    })

  // Set macOS dock icon (in dev mode the app bundle doesn't have one)
  if (process.platform === 'darwin' && app.dock) {
    const dockIconPath = is.dev
      ? join(__dirname, '../../resources/icon.png')
      : join(process.resourcesPath, 'resources/icon.png')
    app.dock.setIcon(nativeImage.createFromPath(dockIconPath))
  }

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  closeDatabase()
  app.quit()
})

export { mainWindow, doubaoView, vendorViews }
