/**
 * TODO-036 — readiness gate for an explicit user switch/show of a vendor view.
 *
 * Electron-free on purpose: the main-process IPC handler supplies the engine
 * home URL, the state store and a webContents-shaped view. That keeps the
 * single-retry / second-failure / other-vendor contract unit-testable without
 * booting Electron (regression review rounds 1–2).
 */
import {
  decideVendorViewAction,
  type VendorViewStateSnapshot,
  type VendorViewStateStore,
} from './vendor-view-state'

export interface VendorViewWebContentsLike {
  loadURL(url: string): Promise<unknown>
  on(event: string, listener: (...args: unknown[]) => void): unknown
  removeListener(event: string, listener: (...args: unknown[]) => void): unknown
}

export interface VendorViewLike {
  webContents: VendorViewWebContentsLike
}

export interface VendorViewReadyDeps {
  vendorName: string
  homeUrl: string
  view: VendorViewLike
  store: VendorViewStateStore
  /** Retry budget; the IPC handler uses 15s, tests use a short value. */
  timeoutMs?: number
  /** Grace for a retry that settles at/after the timeout boundary. */
  settleGraceMs?: number
  logger?: {
    info(message: string): void
    error(message: string): void
  }
}

export interface VendorViewReadyResult {
  ready: boolean
  message?: string
}

export function waitForVendorViewState(
  store: VendorViewStateStore,
  vendorName: string,
  timeoutMs: number,
): Promise<VendorViewStateSnapshot> {
  const started = Date.now()
  return new Promise((resolveSnapshot) => {
    const tick = (): void => {
      const snap = store.snapshot(vendorName)
      if (snap.state !== 'loading' || Date.now() - started >= timeoutMs) {
        return resolveSnapshot(snap)
      }
      setTimeout(tick, 200)
    }
    tick()
  })
}

export function viewLoadFailureMessage(
  vendorName: string,
  snap: VendorViewStateSnapshot,
): string {
  const detail = snap.errorCode === undefined
    ? ''
    : ` (${snap.errorCode}${snap.errorDescription ? ` ${snap.errorDescription}` : ''})`
  return `${vendorName} 页面加载失败${detail}，请检查网络后重试`
}

function loadErrorInfo(err: unknown): { code: number; description: string } {
  const e = err as { errno?: number; code?: string | number; message?: string } | null
  const code = typeof e?.errno === 'number'
    ? e.errno
    : typeof e?.code === 'number' ? e.code : -1
  const description = (typeof e?.code === 'string' && e.code) || e?.message || String(err)
  return { code, description }
}

/**
 * `ready` → attach. `loading` → short bounded wait, then keep the historical
 * first-click behavior. `failed` → exactly one reload on this explicit action;
 * a second failure is reported, never silently attached.
 */
export async function ensureVendorViewReady(
  deps: VendorViewReadyDeps,
): Promise<VendorViewReadyResult> {
  const {
    vendorName,
    homeUrl,
    view,
    store,
    timeoutMs = 15000,
    settleGraceMs = 2000,
    logger,
  } = deps

  let snap = store.snapshot(vendorName)
  if (decideVendorViewAction(snap.state) === 'wait') {
    snap = await waitForVendorViewState(store, vendorName, 10000)
  }
  if (snap.state === 'ready') return { ready: true }
  if (snap.state === 'loading') {
    // Fresh load still in flight after the grace period — do not block the user.
    return { ready: true }
  }

  const attempt = store.begin(vendorName, homeUrl)
  logger?.info(
    `[ipc] vendor ${vendorName} load failed (${snap.errorCode} ${snap.errorDescription}); ` +
    `retrying once (attempt=${attempt}, max_attempts=1)`,
  )

  // Attempt-scoped listeners: a stale ERR_ABORTED from the superseded load
  // carries the old attempt and is ignored by the store.
  const onFinish = (): void => store.markReady(vendorName, homeUrl, attempt)
  const onFail = (...args: unknown[]): void => {
    const isMainFrame = args[4] as boolean
    if (!isMainFrame) return
    store.markFailed(
      vendorName,
      (args[3] as string) || homeUrl,
      args[1] as number,
      args[2] as string,
      attempt,
    )
  }
  view.webContents.on('did-finish-load', onFinish)
  view.webContents.on('did-fail-load', onFail)

  let loadError: unknown
  let timedOut = false
  let timer: ReturnType<typeof setTimeout> | undefined
  const loadSettled = view.webContents.loadURL(homeUrl).then(
    () => { /* resolved — the attempt-scoped listener records ready */ },
    (err: unknown) => { loadError = err },
  )
  const timeout = new Promise<void>((resolveTimeout) => {
    timer = setTimeout(() => {
      timedOut = true
      resolveTimeout()
    }, timeoutMs)
  })
  await Promise.race([loadSettled, timeout])
  if (timer) clearTimeout(timer)

  // A loadURL rejection must never overwrite a retry that already finished.
  if (loadError !== undefined && store.snapshot(vendorName).state !== 'ready') {
    const { code, description } = loadErrorInfo(loadError)
    store.markFailed(vendorName, homeUrl, code, description, attempt)
  }

  // A retry finishing at/after the timeout boundary can still be recorded by
  // the attempt-scoped listener — give it a short grace before declaring it
  // dead, and only then synthesise the timeout failure.
  let after = store.snapshot(vendorName)
  if (after.state === 'loading') {
    after = await waitForVendorViewState(store, vendorName, settleGraceMs)
  }
  if (after.state === 'loading' && timedOut) {
    store.markFailed(vendorName, homeUrl, -101, 'ERR_TIMED_OUT', attempt)
    after = store.snapshot(vendorName)
  }

  // Keep listeners until the final state is known, then remove them.
  view.webContents.removeListener('did-finish-load', onFinish)
  view.webContents.removeListener('did-fail-load', onFail)

  if (after.state === 'ready') return { ready: true }
  const failed = after.state === 'failed' ? after : snap
  logger?.error(
    `[ipc] vendor ${vendorName} retry failed: ${failed.errorCode} ${failed.errorDescription}`,
  )
  return { ready: false, message: viewLoadFailureMessage(vendorName, failed) }
}
