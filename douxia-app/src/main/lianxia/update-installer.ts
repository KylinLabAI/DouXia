/**
 * Update install + restart — the App-layer half of the upgrade lifecycle
 * (plan Phase D decision D1 / Phase E wiring), ported from FaXia
 * `src/main/update-installer.ts`. The SDK owns everything up to "verified
 * package on disk" (`onUpdateReadyToInstall`); this module owns what happens
 * after the user clicks **安装并重启**, per platform:
 *
 * | Platform | Behaviour |
 * |---|---|
 * | Windows | silent NSIS run (`spawn(installer, ['/S'], detached)`) → quit; the installer relaunches when done |
 * | macOS   | reveal the dmg in Finder + an explainer dialog (drag-to-install) → quit — no scriptable reliable install, MVP degrades honestly |
 * | Linux   | AppImage → chmod +x + replace in place + relaunch/quit; deb/rpm → spawn the package manager via pkexec |
 *
 * The downloaded package path lives in the MAIN process (`pendingUpdatePath`
 * in `lianxia/update-lifecycle.ts`) — the renderer never passes a path, it
 * only asks to install. Every failure returns `{ ok: false }` and leaves the
 * running version untouched: a failed update must never block the app.
 */

import { join } from 'node:path'
import { renameSync, chmodSync } from 'node:fs'
import type { ChildProcess } from 'node:child_process'

/** Minimal injected surface — the real deps come from Electron in `index.ts`. */
export interface InstallDeps {
  platform: NodeJS.Platform
  spawn: (command: string, args: readonly string[], opts: { detached: boolean; stdio: 'ignore' }) => ChildProcess
  showItemInFolder: (path: string) => void
  showMessageBox: (opts: { type: 'info'; message: string; detail: string; buttons: string[] }) => Promise<unknown>
  quit: () => void
  relaunch: (opts?: { args?: string[] }) => void
  /** The AppImage target to replace (Linux AppImage installs only). */
  appImagePath: string
}

export type InstallOutcome = { ok: true } | { ok: false; error: string }

/** Installer kinds this module knows how to drive, keyed by file extension. */
const EXE_EXT = '.exe'
const DMG_EXT = '.dmg'
const APPIMAGE_EXT = '.appimage'
const DEB_EXT = '.deb'
const RPM_EXT = '.rpm'

function extOf(filePath: string): string {
  const dot = filePath.lastIndexOf('.')
  return dot === -1 ? '' : filePath.slice(dot).toLowerCase()
}

/** Raw extension as it appears in the URL — canonical case preserved. */
function rawExtOf(filePath: string): string {
  const dot = filePath.lastIndexOf('.')
  return dot === -1 ? '' : filePath.slice(dot)
}

/**
 * Destination for the downloaded package: `<updatesDir>/DouXia-<version><ext>`.
 * The extension comes from the download URL's path (`.exe` / `.dmg` /
 * `.AppImage` / `.deb` / `.rpm`) and drives the per-platform install branch.
 */
export function buildUpdateDestPath(result: { version?: string; downloadUrl?: string }, updatesDir: string): string {
  let ext = ''
  if (result.downloadUrl) {
    try {
      ext = rawExtOf(new URL(result.downloadUrl).pathname)
    } catch {
      ext = '' // the SDK's https gate rejects malformed URLs before any fetch
    }
  }
  return join(updatesDir, `DouXia-${result.version || 'update'}${ext}`)
}

/**
 * Install the downloaded update package, dispatching on the file extension
 * (which encodes both the platform and the packaging format). Resolves after
 * the install hand-off is complete — for win/mac that means the app is about
 * to quit; for a failed hand-off the caller keeps running normally.
 */
export async function installUpdate(filePath: string | null, deps: InstallDeps): Promise<InstallOutcome> {
  if (!filePath) {
    return { ok: false, error: '没有已下载的更新包。' }
  }
  switch (deps.platform) {
    case 'win32':
      return installWindows(filePath, deps)
    case 'darwin':
      return installMacos(filePath, deps)
    case 'linux':
      return installLinux(filePath, deps)
    default:
      return { ok: false, error: `Unsupported platform for in-app install: ${deps.platform}` }
  }
}

/** Windows: silent NSIS install (`/S`), detached so quit cannot kill it. */
function installWindows(filePath: string, deps: InstallDeps): InstallOutcome {
  if (extOf(filePath) !== EXE_EXT) {
    return { ok: false, error: `Expected a Windows .exe installer, got: ${filePath}` }
  }
  deps
    .spawn(filePath, ['/S'], { detached: true, stdio: 'ignore' })
    .on('error', () => {}) // a spawn failure must not crash the quitting process
    .unref?.()
  deps.quit()
  return { ok: true }
}

/** macOS: reveal the dmg + explainer dialog, then quit (drag-to-install). */
async function installMacos(filePath: string, deps: InstallDeps): Promise<InstallOutcome> {
  if (extOf(filePath) !== DMG_EXT) {
    return { ok: false, error: `Expected a macOS .dmg package, got: ${filePath}` }
  }
  deps.showItemInFolder(filePath)
  await deps.showMessageBox({
    type: 'info',
    message: '在访达中完成更新',
    detail:
      '已下载的安装镜像已在访达中高亮显示。打开它并将豆下拖入“应用程序”文件夹即可完成安装。豆下现在将退出。',
    buttons: ['好'],
  })
  deps.quit()
  return { ok: true }
}

/** Linux: AppImage replacement in place, or the system package manager. */
function installLinux(filePath: string, deps: InstallDeps): InstallOutcome {
  const ext = extOf(filePath)
  if (ext === APPIMAGE_EXT) {
    if (!deps.appImagePath) {
      return { ok: false, error: '豆下并非从 AppImage 启动，无法原位替换。' }
    }
    try {
      chmodSync(filePath, 0o755)
      // Atomic on POSIX: the running image keeps its old inode; the next
      // launch picks up the replacement.
      renameSync(filePath, deps.appImagePath)
    } catch (e) {
      return { ok: false, error: e instanceof Error ? e.message : String(e) }
    }
    deps.relaunch()
    deps.quit()
    return { ok: true }
  }
  if (ext === DEB_EXT) {
    deps
      .spawn('pkexec', ['dpkg', '-i', filePath], { detached: true, stdio: 'ignore' })
      .on('error', () => {}) // a spawn failure must not crash the quitting process
    deps.quit()
    return { ok: true }
  }
  if (ext === RPM_EXT) {
    deps
      .spawn('pkexec', ['rpm', '-Uvh', filePath], { detached: true, stdio: 'ignore' })
      .on('error', () => {}) // a spawn failure must not crash the quitting process
    deps.quit()
    return { ok: true }
  }
  return { ok: false, error: `Unsupported Linux package format: ${filePath}` }
}
