/**
 * TODO-036 — behavioural coverage for the IPC readiness gate (regression
 * review round 2 finding #1). The helper is Electron-free by design, so the
 * single-retry / second-failure / other-vendor contract is exercised with a
 * fake webContents instead of only asserting source strings.
 */
import { describe, it, expect } from 'vitest'
import { VendorViewStateStore } from '../src/main/vendor-view-state'
import { ensureVendorViewReady } from '../src/main/vendor-view-ready'

const HOME = 'https://www.doubao.com/chat/'
const YUANBAO_HOME = 'https://yuanbao.tencent.com/chat'

class FakeView {
  private readonly listeners = new Map<string, ((...args: unknown[]) => void)[]>()
  readonly loadCalls: string[] = []

  constructor(private readonly loadImpl?: (url: string) => Promise<unknown>) {}

  readonly webContents = {
    loadURL: async (url: string): Promise<unknown> => {
      this.loadCalls.push(url)
      return this.loadImpl ? this.loadImpl(url) : undefined
    },
    on: (event: string, listener: (...args: unknown[]) => void): void => {
      const existing = this.listeners.get(event) ?? []
      existing.push(listener)
      this.listeners.set(event, existing)
    },
    removeListener: (event: string, listener: (...args: unknown[]) => void): void => {
      const existing = this.listeners.get(event) ?? []
      this.listeners.set(event, existing.filter((fn) => fn !== listener))
    },
  }

  emit(event: string, ...args: unknown[]): void {
    for (const listener of [...(this.listeners.get(event) ?? [])]) listener(...args)
  }

  listenerCount(event: string): number {
    return this.listeners.get(event)?.length ?? 0
  }
}

function failedDoubaoStore(): VendorViewStateStore {
  const store = new VendorViewStateStore()
  store.begin('doubao', HOME)
  store.markFailed('doubao', HOME, -2, 'ERR_FAILED')
  return store
}

const nextTick = (): Promise<void> => new Promise((resolve) => setTimeout(resolve, 0))

describe('ensureVendorViewReady (TODO-036)', () => {
  it('attaches a ready view without any reload', async () => {
    const store = new VendorViewStateStore()
    store.begin('doubao', HOME)
    store.markReady('doubao', HOME)
    const view = new FakeView(async () => { throw new Error('must not load') })

    const result = await ensureVendorViewReady({
      vendorName: 'doubao', homeUrl: HOME, view, store,
    })

    expect(result).toEqual({ ready: true })
    expect(view.loadCalls).toEqual([])
  })

  it('retries a failed view exactly once and succeeds on explicit user action', async () => {
    const store = failedDoubaoStore()
    let finish!: () => void
    const finished = new Promise<void>((resolve) => { finish = resolve })
    const view = new FakeView(async () => { await finished })

    const pending = ensureVendorViewReady({
      vendorName: 'doubao', homeUrl: HOME, view, store, timeoutMs: 1000,
    })
    await nextTick()
    view.emit('did-finish-load')
    finish()

    await expect(pending).resolves.toEqual({ ready: true })
    expect(view.loadCalls).toEqual([HOME])
    expect(store.snapshot('doubao').state).toBe('ready')
    expect(view.listenerCount('did-finish-load')).toBe(0)
    expect(view.listenerCount('did-fail-load')).toBe(0)
  })

  it('reports VIEW_LOAD_FAILED with the Chromium code when the single retry fails', async () => {
    const store = failedDoubaoStore()
    const view = new FakeView(async () => {
      throw Object.assign(new Error('ERR_FAILED'), { errno: -2, code: 'ERR_FAILED' })
    })

    const result = await ensureVendorViewReady({
      vendorName: 'doubao', homeUrl: HOME, view, store, timeoutMs: 1000, settleGraceMs: 20,
    })

    expect(result.ready).toBe(false)
    expect(result.message).toContain('-2')
    expect(result.message).toContain('ERR_FAILED')
    expect(view.loadCalls).toEqual([HOME])
    expect(store.snapshot('doubao')).toMatchObject({ state: 'failed', errorCode: -2 })
  })

  it('bounds a stalled retry with ERR_TIMED_OUT instead of hanging', async () => {
    const store = failedDoubaoStore()
    const view = new FakeView(() => new Promise<void>(() => {}))

    const result = await ensureVendorViewReady({
      vendorName: 'doubao', homeUrl: HOME, view, store, timeoutMs: 30, settleGraceMs: 20,
    })

    expect(result.ready).toBe(false)
    expect(result.message).toContain('ERR_TIMED_OUT')
    expect(store.snapshot('doubao')).toMatchObject({ state: 'failed', errorCode: -101 })
    expect(view.loadCalls).toEqual([HOME])
  })

  it('accepts a retry that finishes just after the timeout boundary', async () => {
    const store = failedDoubaoStore()
    const view = new FakeView(() => new Promise<void>(() => {}))

    const pending = ensureVendorViewReady({
      vendorName: 'doubao', homeUrl: HOME, view, store, timeoutMs: 20, settleGraceMs: 500,
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    view.emit('did-finish-load')

    await expect(pending).resolves.toEqual({ ready: true })
    expect(store.snapshot('doubao').state).toBe('ready')
  })

  it('does not overwrite a boundary success with a late failure event', async () => {
    const store = failedDoubaoStore()
    const view = new FakeView(() => new Promise<void>(() => {}))

    const pending = ensureVendorViewReady({
      vendorName: 'doubao', homeUrl: HOME, view, store, timeoutMs: 20, settleGraceMs: 500,
    })
    await new Promise((resolve) => setTimeout(resolve, 30))
    view.emit('did-finish-load')
    view.emit('did-fail-load', -2, 'ERR_FAILED', HOME, true)

    await expect(pending).resolves.toEqual({ ready: true })
    expect(store.snapshot('doubao').state).toBe('ready')
  })

  it('leaves other vendors unchanged', async () => {
    const store = failedDoubaoStore()
    store.begin('yuanbao', YUANBAO_HOME)
    store.markReady('yuanbao', YUANBAO_HOME)
    const view = new FakeView(async () => { throw new Error('must not load') })

    const result = await ensureVendorViewReady({
      vendorName: 'yuanbao', homeUrl: YUANBAO_HOME, view, store,
    })

    expect(result).toEqual({ ready: true })
    expect(view.loadCalls).toEqual([])
    expect(store.snapshot('yuanbao').state).toBe('ready')
    expect(store.snapshot('doubao').state).toBe('failed')
  })
})
