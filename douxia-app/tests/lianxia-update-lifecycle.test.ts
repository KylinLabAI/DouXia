/**
 * Update installer + scheduler (plan Phase D D1 / Phase E) — the App-layer
 * half of the upgrade lifecycle.
 *
 * The SDK owns everything up to "verified package on disk"; these tests pin
 * what DouXia adds on top:
 *   - `buildUpdateDestPath` derives `<updatesDir>/DouXia-<version><ext>` from
 *     the download URL (the extension drives the per-platform install branch);
 *   - `installUpdate` dispatches per platform and NEVER throws — every
 *     failure returns `{ ok: false }` with the running version untouched;
 *   - the scheduler probes once after the startup delay, repeats in-process,
 *     swallows rejections (silent-failure rule) and notifies only on updates.
 */
import { describe, it, expect, vi } from 'vitest'
import { join } from 'node:path'
import type { ChildProcess } from 'node:child_process'
import { buildUpdateDestPath, installUpdate, type InstallDeps } from '../src/main/lianxia/update-installer'
import { startUpdateCheckLoop, UPDATE_CHECK_FIRST_DELAY_MS, UPDATE_CHECK_INTERVAL_MS, type UpdateCheckTimers } from '../src/main/lianxia/update-check-scheduler'
import { isUpdateDownloading, setUpdateDownloading } from '../src/main/lianxia/update-lifecycle'

describe('buildUpdateDestPath', () => {
  const dir = join('/tmp', 'userData', 'updates')

  it('derives the file name from version + URL extension', () => {
    expect(buildUpdateDestPath({ version: '1.1.0', downloadUrl: 'https://r.example/DouXia-1.1.0.dmg' }, dir)).toBe(
      join(dir, 'DouXia-1.1.0.dmg'),
    )
    expect(buildUpdateDestPath({ version: '1.1.0', downloadUrl: 'https://r.example/DouXia-Setup-1.1.0.exe' }, dir)).toBe(
      join(dir, 'DouXia-1.1.0.exe'),
    )
    expect(buildUpdateDestPath({ version: '1.1.0', downloadUrl: 'https://r.example/douxia-1.1.0.AppImage' }, dir)).toBe(
      join(dir, 'DouXia-1.1.0.AppImage'),
    )
  })

  it('falls back gracefully without a usable URL', () => {
    expect(buildUpdateDestPath({ version: '1.1.0' }, dir)).toBe(join(dir, 'DouXia-1.1.0'))
    expect(buildUpdateDestPath({ downloadUrl: 'not a url' }, dir)).toBe(join(dir, 'DouXia-update'))
  })
})

interface DepsState {
  spawned: string[]
  quit: boolean
  relaunched: boolean
}

function makeDeps(overrides: Partial<InstallDeps> = {}): { deps: InstallDeps; state: DepsState } {
  const state: DepsState = { spawned: [], quit: false, relaunched: false }
  const deps: InstallDeps = {
    platform: 'win32' as NodeJS.Platform,
    spawn: ((command: string) => {
      state.spawned.push(command)
      // Chainable like a real ChildProcess (`.on(...).unref()`).
      const proc = { unref: () => {}, on: () => proc } as unknown as ChildProcess
      return proc
    }) as InstallDeps['spawn'],
    showItemInFolder: () => {},
    showMessageBox: async () => ({}),
    quit: () => {
      state.quit = true
    },
    relaunch: () => {
      state.relaunched = true
    },
    appImagePath: '/tmp/apps/DouXia.AppImage',
    ...overrides,
  }
  return { deps, state }
}

describe('installUpdate', () => {
  it('refuses without a downloaded package', async () => {
    const { deps, state } = makeDeps()
    await expect(installUpdate(null, deps)).resolves.toEqual({ ok: false, error: expect.any(String) })
    expect(state.quit).toBe(false)
  })

  it('windows: spawns the NS installer silently and quits', async () => {
    const { deps, state } = makeDeps({ platform: 'win32' })
    await expect(installUpdate('/u/DouXia-1.1.0.exe', deps)).resolves.toEqual({ ok: true })
    expect(state.spawned).toEqual(['/u/DouXia-1.1.0.exe'])
    expect(state.quit).toBe(true)
  })

  it('macos: reveals the dmg, explains, and quits (drag-to-install)', async () => {
    const { deps, state } = makeDeps({ platform: 'darwin' })
    await expect(installUpdate('/u/DouXia-1.1.0.dmg', deps)).resolves.toEqual({ ok: true })
    expect(state.quit).toBe(true)
    expect(state.spawned).toHaveLength(0)
  })

  it('linux appimage: replaces in place (real files) and relaunches', async () => {
    const { mkdtempSync, writeFileSync, chmodSync, existsSync, statSync, rmSync } = await import('node:fs')
    const { tmpdir } = await import('node:os')
    const { join } = await import('node:path')
    const dir = mkdtempSync(join(tmpdir(), 'douxia-update-test-'))
    try {
      const src = join(dir, 'DouXia-1.1.0.AppImage')
      const dest = join(dir, 'DouXia.AppImage')
      writeFileSync(src, 'appimage-bytes')
      chmodSync(src, 0o600) // downloaded files may arrive non-executable
      const { deps, state } = makeDeps({ platform: 'linux', appImagePath: dest })
      await expect(installUpdate(src, deps)).resolves.toEqual({ ok: true })
      expect(state.relaunched).toBe(true)
      expect(state.quit).toBe(true)
      // The running image is replaced in place: the old file is gone and the
      // destination holds the downloaded bytes, now executable.
      expect(existsSync(src)).toBe(false)
      expect(existsSync(dest)).toBe(true)
      // Windows has no POSIX executable bit, so assert it only where it exists.
      if (process.platform !== 'win32') expect(statSync(dest).mode & 0o111).not.toBe(0)
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })

  it('platform/package mismatches fail honestly', async () => {
    const { deps, state } = makeDeps({ platform: 'win32' })
    await expect(installUpdate('/u/DouXia-1.1.0.dmg', deps)).resolves.toMatchObject({ ok: false })
    expect(state.quit).toBe(false)
  })

  it('keeps a single-flight download flag', () => {
    expect(isUpdateDownloading()).toBe(false)
    setUpdateDownloading(true)
    expect(isUpdateDownloading()).toBe(true)
    setUpdateDownloading(false)
    expect(isUpdateDownloading()).toBe(false)
  })
})

describe('startUpdateCheckLoop', () => {
  /** Deterministic timers: run() collects callbacks for manual firing. */
  function makeTimers(): UpdateCheckTimers & { fireTimeouts(): void; fireIntervals(): void } {
    const timeouts: Array<() => void> = []
    const intervals: Array<() => void> = []
    return {
      setTimeout: (fn: () => void) => (timeouts.push(fn), timeouts.length - 1),
      setInterval: (fn: () => void) => (intervals.push(fn), intervals.length - 1),
      fireTimeouts: () => timeouts.splice(0).forEach((fn) => fn()),
      fireIntervals: () => intervals.forEach((fn) => fn()),
    }
  }

  it('probes after the startup delay and notifies on updates', async () => {
    const timers = makeTimers()
    const probe = vi.fn(async () => ({ action: 'optional', version: '1.1.0', isForceUpgrade: false, source: 'lianxia' }) as never)
    const notify = vi.fn()
    startUpdateCheckLoop({ probe, notify, log: { info: () => {}, warn: () => {} } }, timers)
    expect(probe).not.toHaveBeenCalled()
    timers.fireTimeouts()
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1))
    expect(notify).toHaveBeenCalledTimes(1)
    // In-process repeat.
    timers.fireIntervals()
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(2))
  })

  it('stays silent when up-to-date and swallows probe failures', async () => {
    const timers = makeTimers()
    let fail = false
    const probe = vi.fn(async () => {
      if (fail) throw new Error('offline')
      return null
    })
    const notify = vi.fn()
    const warns: unknown[] = []
    startUpdateCheckLoop({ probe, notify, log: { info: () => {}, warn: (m, f) => warns.push({ m, f }) } }, timers)
    timers.fireTimeouts()
    await vi.waitFor(() => expect(probe).toHaveBeenCalledTimes(1))
    expect(notify).not.toHaveBeenCalled()
    fail = true
    timers.fireIntervals()
    await vi.waitFor(() => expect(warns.length).toBe(1))
    expect(notify).not.toHaveBeenCalled()
  })

  it('keeps the documented cadence constants', () => {
    expect(UPDATE_CHECK_FIRST_DELAY_MS).toBe(10_000)
    expect(UPDATE_CHECK_INTERVAL_MS).toBe(24 * 60 * 60 * 1000)
  })
})
