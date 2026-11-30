/**
 * TODO-036 — the vendor view-state IPC contract must stay wired end-to-end:
 * main-process state push → preload bridge → renderer placeholder. This test
 * guards the wiring that cannot be exercised in a unit test without Electron.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { resolve } from 'node:path'

const APP_ROOT = resolve(__dirname, '..')
const read = (rel: string): string => readFileSync(resolve(APP_ROOT, rel), 'utf8')

describe('TODO-036 vendor view-state IPC wiring', () => {
  const ipc = read('src/main/ipc.ts')
  const main = read('src/main/index.ts')
  const readyModule = read('src/main/vendor-view-ready.ts')
  const preload = read('src/preload/index.ts')
  const renderer = read('src/renderer/src/views/VendorChat.vue')

  it('exposes and pushes the view-state contract from the main process', () => {
    expect(ipc).toContain("ipcMain.handle('vendor:view-state'")
    expect(main).toContain("'vendor:view-state-changed'")
    expect(ipc).toContain("fail('VIEW_LOAD_FAILED'")
  })

  it('gates both explicit user actions through the single readiness helper', () => {
    const switchBody = ipc.slice(
      ipc.indexOf("ipcMain.handle('vendor:switch'"),
      ipc.indexOf("ipcMain.handle('doubao:diagnose-dom'"),
    )
    const showBody = ipc.slice(
      ipc.indexOf("ipcMain.handle('vendor:show-view'"),
      ipc.indexOf("ipcMain.handle('vendor:switch'"),
    )
    expect(switchBody).toContain('ensureVendorViewReady')
    expect(showBody).toContain('ensureVendorViewReady')
    // Bounded retry with retry metadata and a boundary settle grace
    // (review round 1 findings #2/#4, round 2 finding #2).
    expect(readyModule).toContain('Promise.race')
    expect(readyModule).toContain('ERR_TIMED_OUT')
    expect(readyModule).toContain('max_attempts=1')
    expect(readyModule).toContain('settleGraceMs')
    expect(ipc).toContain('ensureVendorViewReadyCore')
  })

  it('bridges the state request and change event through preload', () => {
    expect(preload).toContain("ipcRenderer.invoke('vendor:view-state', vendorName)")
    expect(preload).toContain("ipcRenderer.on('vendor:view-state-changed'")
    expect(preload).toContain('onViewStateChanged')
  })

  it('renders failure/retry copy and never claims a failed view is loaded', () => {
    expect(renderer).toContain("vendorChat.loadFailed")
    expect(renderer).toContain("vendorChat.retryLoad")
    expect(renderer).toContain("vendorChat.loading")
    expect(renderer).toContain("result.success === false")
    // Review round 1 finding #1: use the structured failed snapshot rather
    // than the prose envelope, so the Chromium code stays visible.
    expect(renderer).toContain('applyFailedStateFallback')
    expect(renderer).not.toContain('lastError.value = { description: result.error?.message }')
  })
})
