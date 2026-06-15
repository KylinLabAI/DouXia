import { app, shell, BrowserWindow, BrowserView, Menu, nativeImage } from 'electron'
import { join } from 'path'
import { electronApp, optimizer, is } from '@electron-toolkit/utils'
import { initDatabase, closeDatabase, runCleanup, getSetting } from './database'
import { registerIpcHandlers } from './ipc'
import { getEngine, getAllEngines } from './engines/registry'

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
      sandbox: false
    }
  })

  vendorViews.set(vendorName, view)

  // Keep backward compat
  if (vendorName === 'doubao') {
    doubaoView = view
    ;(global as any).__doubaoView = view
  }

  // Load URL but don't add to window — caller controls visibility
  view.webContents.loadURL(engine.homeUrl)

  // Auto-capture for all vendors
  view.webContents.on('did-finish-load', () => {
    const autoEnabled = getSetting('auto_capture') === 'true'
    if (autoEnabled) {
      view.webContents.send('capture:set-auto', true)
    }
  })

  console.log(`[main] Created BrowserView for ${vendorName} (${engine.homeUrl})`)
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
    title: '豆荚',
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
  const TAB_BAR_HEIGHT = 40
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

// Ensure userData is always %APPDATA%/doujia/ regardless of how we launch
// (running `electron out/main/index.js` defaults to "Electron" app name)
app.setPath('userData', join(app.getPath('appData'), 'doujia'))

app.whenReady().then(() => {
  electronApp.setAppUserModelId('com.doujia.app')

  app.on('browser-window-created', (_, window) => {
    optimizer.watchWindowShortcuts(window)
  })

  initDatabase()
  registerIpcHandlers()
  Menu.setApplicationMenu(null)
  createWindow()

  app.on('activate', () => {
    if (BrowserWindow.getAllWindows().length === 0) createWindow()
  })
})

app.on('window-all-closed', () => {
  closeDatabase()
  if (process.platform !== 'darwin') {
    app.quit()
  }
})

export { mainWindow, doubaoView, vendorViews }
