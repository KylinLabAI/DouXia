/**
 * TODO-037 — Doubao group-capture request gate, extracted from ipc.ts so the
 * view-state gate, timeout and cancellation reasons are behaviourally
 * testable without Electron (regression review round 1 finding #2).
 */
import {
  groupCaptureGateReason,
  unavailableGroupCapture,
  type GroupCaptureReason,
  type GroupCaptureResult,
} from '../shared/group-capture'

export type GroupCaptureResolver = (raw: unknown, reason?: GroupCaptureReason) => void

export interface GroupCaptureRequestDeps {
  /** TODO-036 snapshot for the Doubao view, read at request time. */
  viewState: { state: string }
  isViewDestroyed: () => boolean
  sendRequest: () => void
  abort: (reason: string) => void
  /** The IPC handler uses a global resolver so `capture:cancel-import` can settle it. */
  registerResolver: (resolver: GroupCaptureResolver | null) => void
  timeoutMs: number
  logger?: { info(message: string): void; error(message: string): void }
}

export function createGroupCaptureRequest(
  deps: GroupCaptureRequestDeps,
): () => Promise<GroupCaptureResult> {
  return () => {
    const gateReason = groupCaptureGateReason(deps.viewState.state)
    if (gateReason) {
      deps.logger?.info(`[import] group capture skipped: doubao view state=${deps.viewState.state}`)
      return Promise.resolve(unavailableGroupCapture(gateReason))
    }

    return new Promise((resolve) => {
      let timer: ReturnType<typeof setTimeout> | undefined
      const settle: GroupCaptureResolver = (raw, overrideReason) => {
        if (timer) clearTimeout(timer)
        deps.registerResolver(null)
        const payload = raw && typeof raw === 'object' ? (raw as Partial<GroupCaptureResult>) : {}
        const rawGroups = Array.isArray(payload.groups)
          ? payload.groups
          : Array.isArray(raw) ? raw : []
        const clean = rawGroups
          .filter((g: any) => g && typeof g.name === 'string' && g.name.trim() && Array.isArray(g.ids))
          .map((g: any) => ({ name: g.name.trim(), ids: g.ids.filter((id: any) => typeof id === 'string' && id) }))
          .filter((g: any) => g.ids.length > 0)
        const scrapeReason = overrideReason ?? payload.reason ?? null
        const usable = scrapeReason === null && clean.length > 0
        resolve({
          groups: clean,
          status: usable ? 'ok' : 'unavailable',
          reason: usable ? null : (scrapeReason ?? 'NO_CHAT_LINKS'),
        })
      }

      timer = setTimeout(() => {
        deps.registerResolver(null)
        deps.logger?.info(`[import] group capture timed out after ${deps.timeoutMs}ms`)
        deps.abort('timeout')
        settle(null, 'TIMEOUT')
      }, deps.timeoutMs)
      deps.registerResolver(settle)

      try {
        if (deps.isViewDestroyed()) throw new Error('view destroyed')
        deps.logger?.info(`[import] group capture request dispatching (timeout ${deps.timeoutMs}ms)`)
        deps.sendRequest()
      } catch (err) {
        deps.logger?.error(`[import] group capture request failed: ${String(err)}`)
        settle(null, 'VIEW_NOT_READY')
      }
    })
  }
}
