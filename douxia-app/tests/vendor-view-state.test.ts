/**
 * TODO-036 — vendor BrowserView load state must be a first-class contract.
 *
 * Red-first regression coverage: the old code cached a failed view with no
 * load-state flag and `vendor:switch` reattached it because it only checked
 * `isDestroyed()`. These tests pin the state contract that makes an explicit
 * retry (and a second-failure envelope) possible, plus stale-failure
 * suppression so an intentional retry is not poisoned by ERR_ABORTED.
 */
import { describe, it, expect } from 'vitest'
import {
  VendorViewStateStore,
  decideVendorViewAction,
  type VendorViewStateSnapshot,
} from '../src/main/vendor-view-state'

const HOME = 'https://www.doubao.com/chat/'

describe('VendorViewStateStore (TODO-036)', () => {
  it('starts loading with the attempted URL and no error fields', () => {
    const store = new VendorViewStateStore()
    store.begin('doubao', HOME)
    expect(store.snapshot('doubao')).toEqual({
      vendor: 'doubao',
      state: 'loading',
      url: HOME,
    })
  })

  it('marks a failed main-frame load with the Chromium code and description', () => {
    const store = new VendorViewStateStore()
    store.begin('doubao', HOME)
    store.markFailed('doubao', HOME, -105, 'ERR_NAME_NOT_RESOLVED')
    const snap = store.snapshot('doubao')
    expect(snap.state).toBe('failed')
    expect(snap.errorCode).toBe(-105)
    expect(snap.errorDescription).toBe('ERR_NAME_NOT_RESOLVED')
  })

  it('reports an unknown vendor as loading without inventing error fields', () => {
    const store = new VendorViewStateStore()
    expect(store.snapshot('yuanbao')).toEqual({
      vendor: 'yuanbao',
      state: 'loading',
      url: '',
    })
  })

  it('ignores a stale failure from a superseded navigation (e.g. ERR_ABORTED on retry)', () => {
    const store = new VendorViewStateStore()
    store.begin('doubao', HOME)
    store.markFailed('doubao', 'https://old.example/', -3, 'ERR_ABORTED')
    expect(store.snapshot('doubao').state).toBe('loading')
  })

  it('clears the previous failure when an explicit retry begins', () => {
    const store = new VendorViewStateStore()
    store.begin('doubao', HOME)
    store.markFailed('doubao', HOME, -105, 'ERR_NAME_NOT_RESOLVED')
    store.begin('doubao', HOME)
    expect(store.snapshot('doubao')).toEqual({
      vendor: 'doubao',
      state: 'loading',
      url: HOME,
    })
  })

  it('supports retry success then retry failure on the same URL', () => {
    const store = new VendorViewStateStore()
    const changes: VendorViewStateSnapshot[] = []
    const storeWithEvents = new VendorViewStateStore((s) => changes.push(s))

    // Initial failure.
    storeWithEvents.begin('doubao', HOME)
    storeWithEvents.markFailed('doubao', HOME, -101, 'ERR_TIMED_OUT')
    expect(storeWithEvents.snapshot('doubao').state).toBe('failed')

    // Explicit retry succeeds.
    storeWithEvents.begin('doubao', HOME)
    storeWithEvents.markReady('doubao', HOME)
    expect(storeWithEvents.snapshot('doubao').state).toBe('ready')

    // A later load can fail again; the same contract still reports it.
    storeWithEvents.begin('doubao', HOME)
    storeWithEvents.markFailed('doubao', HOME, -101, 'ERR_TIMED_OUT')
    expect(storeWithEvents.snapshot('doubao').state).toBe('failed')
    expect(changes.length).toBeGreaterThan(0)
    expect(changes.at(-1)?.state).toBe('failed')

    // Base store keeps the two attempts independent from the eventful one.
    store.begin('doubao', HOME)
    store.markReady('doubao', HOME)
    expect(store.snapshot('doubao').state).toBe('ready')
  })
})

describe('decideVendorViewAction (TODO-036)', () => {
  it('attaches a ready view, retries a failed view once, and waits for a loading view', () => {
    expect(decideVendorViewAction('ready')).toBe('attach')
    expect(decideVendorViewAction('failed')).toBe('retry')
    expect(decideVendorViewAction('loading')).toBe('wait')
  })
})
