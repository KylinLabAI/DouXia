/**
 * TODO-036 — first-class load state for vendor BrowserViews.
 *
 * The main process owns this contract: a cached view is only safe to attach
 * when its latest home-page load actually finished. `vendor:switch` and
 * `vendor:show-view` consume it, `vendor:view-state` exposes it to the
 * renderer, and TODO-037 reads it to explain a skipped Doubao group capture.
 *
 * Kept free of Electron imports so the contract can be unit-tested directly.
 */
export type VendorViewLoadState = 'loading' | 'ready' | 'failed'

export interface VendorViewStateSnapshot {
  vendor: string
  state: VendorViewLoadState
  url: string
  errorCode?: number
  errorDescription?: string
}

export type VendorViewAction = 'attach' | 'retry' | 'wait'

interface VendorViewRecord {
  state: VendorViewLoadState
  url: string
  errorCode?: number
  errorDescription?: string
  attempt: number
}

export class VendorViewStateStore {
  private readonly records = new Map<string, VendorViewRecord>()

  constructor(
    private onChange?: (snapshot: VendorViewStateSnapshot) => void,
  ) {}

  /** Install the main-process → renderer push (set once during startup). */
  setOnChange(callback?: (snapshot: VendorViewStateSnapshot) => void): void {
    this.onChange = callback
  }

  /** Start (or restart) a home-page load; clears any previous failure. */
  begin(vendor: string, url: string): number {
    const attempt = (this.records.get(vendor)?.attempt ?? 0) + 1
    this.write(vendor, { state: 'loading', url, attempt })
    return attempt
  }

  /** The latest main-frame load finished; the view is safe to attach. */
  markReady(vendor: string, url: string, attempt?: number): void {
    const current = this.records.get(vendor)
    if (!current || !this.isCurrent(current, url, attempt)) return
    this.write(vendor, { state: 'ready', url, attempt: current.attempt })
  }

  /** The latest main-frame load failed; carry the Chromium code/description. */
  markFailed(
    vendor: string,
    url: string,
    errorCode: number,
    errorDescription: string,
    attempt?: number,
  ): void {
    const current = this.records.get(vendor)
    if (!current || !this.isCurrent(current, url, attempt)) return
    // A completed load cannot fail again without a new attempt — this keeps a
    // late/boundary failure event from overwriting a successful retry.
    if (current.state === 'ready') return
    this.write(vendor, {
      state: 'failed',
      url,
      errorCode,
      errorDescription,
      attempt: current.attempt,
    })
  }

  /** Contract consumed by IPC and the renderer. Unknown vendors are `loading`. */
  snapshot(vendor: string): VendorViewStateSnapshot {
    const rec = this.records.get(vendor)
    if (!rec) return { vendor, state: 'loading', url: '' }
    const snap: VendorViewStateSnapshot = {
      vendor,
      state: rec.state,
      url: rec.url,
    }
    if (rec.state === 'failed') {
      snap.errorCode = rec.errorCode
      snap.errorDescription = rec.errorDescription
    }
    return snap
  }

  private isCurrent(current: VendorViewRecord, url: string, attempt?: number): boolean {
    if (current.url !== url) return false
    return attempt === undefined || attempt === current.attempt
  }

  private write(vendor: string, record: VendorViewRecord): void {
    this.records.set(vendor, record)
    this.onChange?.(this.snapshot(vendor))
  }
}

/** Map the tracked state to the one action an explicit user switch/show may take. */
export function decideVendorViewAction(state: VendorViewLoadState): VendorViewAction {
  if (state === 'ready') return 'attach'
  if (state === 'failed') return 'retry'
  return 'wait'
}

/** Single main-process instance shared by the view factory and IPC handlers. */
export const vendorViewStates = new VendorViewStateStore()
