/**
 * Startup background update check (plan Phase E), ported from FaXia
 * `src/main/update-check-scheduler.ts`.
 *
 * A quiet probe fires once ~10 s after app readiness (never blocking the
 * window) and then every 24 h in-process. The weekly cache lives in the SDK's
 * upgrade orchestration (`lianxia/upgrade.ts` delegates to `checkForUpdate`),
 * so the server is still hit at most once a week. Failure is silent by
 * design: offline / server-down is logged and skipped, never surfaced. A
 * discovered update is pushed to the renderer via `notify` — the renderer
 * owns the prompt UI; the in-app download + install also start from the
 * renderer.
 */

import type { NormalizedUpgradeResult } from '@lianxia/sdk'

/** The payload pushed to the renderer when a newer release exists. */
export type UpdateAvailablePayload = NormalizedUpgradeResult

export interface UpdateCheckLoopDeps {
  /**
   * One quiet probe. Resolves the payload when a NEWER release exists;
   * resolves null when up-to-date / disabled / unconfigured. May reject —
   * the loop swallows rejections (silent-failure rule).
   */
  probe: () => Promise<UpdateAvailablePayload | null>
  /** Hand a discovered update to the renderer. */
  notify: (update: UpdateAvailablePayload) => void
  /** DouXia shared logger surface (`info`/`warn` with a module tag). */
  log: {
    info: (msg: string, fields?: Record<string, unknown>) => void
    warn: (msg: string, fields?: Record<string, unknown>) => void
  }
}

/** First probe delay after readiness — keeps window-ready latency at zero. */
export const UPDATE_CHECK_FIRST_DELAY_MS = 10_000
/** In-process repeat period (weekly cache bounds the network hit to weekly). */
export const UPDATE_CHECK_INTERVAL_MS = 24 * 60 * 60 * 1000

/** Minimal timer surface, injectable so tests can drive time deterministically. */
export interface UpdateCheckTimers {
  setTimeout: (fn: () => void, ms: number) => unknown
  setInterval: (fn: () => void, ms: number) => unknown
}

/**
 * Start the loop. Fire-and-forget: the first probe is scheduled on a timer,
 * every run's rejection is logged (never thrown), and a discovered update is
 * delivered exactly once per probe.
 */
export function startUpdateCheckLoop(deps: UpdateCheckLoopDeps, timers: UpdateCheckTimers = globalThis): void {
  const runOnce = async (): Promise<void> => {
    try {
      const update = await deps.probe()
      if (update) {
        deps.notify(update)
        deps.log.info('[lianxia] update available', {
          version: update.version,
          source: update.source,
          forced: update.isForceUpgrade,
        })
      }
    } catch (e) {
      // Silent failure: offline / error → log and skip, never surface.
      deps.log.warn('[lianxia] startup update check skipped', {
        error: e instanceof Error ? e.message : String(e),
      })
    }
  }
  timers.setTimeout(() => {
    void runOnce()
  }, UPDATE_CHECK_FIRST_DELAY_MS)
  const handle = timers.setInterval(() => {
    void runOnce()
  }, UPDATE_CHECK_INTERVAL_MS)
  // Node keeps a ref'd interval alive; harmless in Electron main, but a plain
  // node process (CLI reuse) should not be held open by the scheduler.
  const unref = (handle as { unref?: () => void })?.unref
  if (typeof unref === 'function') unref.call(handle)
}
