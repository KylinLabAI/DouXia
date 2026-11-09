/**
 * lianxia/slider-bridge.ts — wires the slider flow (`withSliderChallenge`) to
 * the renderer and the main window lifecycle (DouXia adaptation of FaXia's
 * inline `requestSlider` + delivery queue in `src/main/index.ts`).
 *
 * The challenge UI lives in the renderer, but the flow runs in the main
 * process, so:
 *   1. every escalation asks for a solution via a queued push to the focused
 *      window (`lianxia:slider-challenge`);
 *   2. a window that is not ready to receive events does not lose the
 *      challenge — it stays displayed and is served through the renderer's
 *      `lianxia:slider-pending` probe once the window finishes loading;
 *   3. the user's answer comes back through `lianxia:slider-solve`, a cancel
 *      through `lianxia:slider-cancel`; a main-initiated dismissal (a
 *      concurrent escalation superseding the displayed challenge) is pushed
 *      via `lianxia:slider-dismiss` so the overlay never goes stale.
 *
 * The window surface is injected (`configureSliderBridge`) so the module stays
 * unit-testable outside Electron. `runWithSlider` is the single entry every
 * SDK caller uses — both the startup hook and the IPC handlers.
 */
import type { SliderChallenge, SliderSolution } from '@lianxia/sdk'
import { isSliderSolutionFor, withSliderChallenge, getLastSliderRejection, type SliderRequest } from './slider'
import { warn } from '../../shared/logger'

export { isSliderSolutionFor, getPendingSliderChallenge, getLastSliderRejection, resetPendingSliderChallenge } from './slider'
export type { SliderRejection } from './slider'

/** How long a not-yet-loaded window may delay a challenge before it is parked. */
const WINDOW_READY_TIMEOUT_MS = 30_000

export interface SliderBridgeDeps {
  /** The main window, or `null` while it does not exist (startup, closed). */
  getWindow: () => { isDestroyed(): boolean; webContents: { isLoading(): boolean; send(channel: string, payload: unknown): void } } | null
  /** Resolves when the main window can receive events, or after the timeout. */
  waitForWindowReady: (timeoutMs: number) => Promise<boolean>
}

interface BridgeState {
  deps: SliderBridgeDeps | null
  resolver: ((solution: SliderSolution | null) => void) | null
  /** The challenge the renderer is currently showing (parked or pushed). */
  displayed: SliderChallenge | null
}

const state: BridgeState = {
  deps: null,
  resolver: null,
  displayed: null,
}

/** Install the window surface. Called once from the main startup. */
export function configureSliderBridge(deps: SliderBridgeDeps): void {
  state.deps = deps
}

function sendToRenderer(channel: string, payload: unknown): void {
  const win = state.deps?.getWindow()
  if (!win || win.isDestroyed()) return
  try {
    win.webContents.send(channel, payload)
  } catch (e) {
    warn('lianxia', '[lianxia] slider push to renderer failed', { channel, error: e instanceof Error ? e.message : String(e) })
  }
}

/**
 * Push the challenge to the renderer. If the window never becomes ready
 * within the timeout the challenge stays displayed — `lianxia:slider-pending`
 * still exposes it (with the last rejection reason, if any).
 */
async function deliver(challenge: SliderChallenge, rejected: boolean): Promise<void> {
  state.displayed = challenge
  const ready = await state.deps?.waitForWindowReady(WINDOW_READY_TIMEOUT_MS)
  if (!ready) {
    warn('lianxia', '[lianxia] slider challenge parked — window not ready in time')
    return
  }
  sendToRenderer('lianxia:slider-challenge', {
    challenge,
    rejected,
    rejection: getLastSliderRejection(),
  })
}

/**
 * The `SliderRequest` used by every SDK caller: push the challenge to the
 * renderer and await the user's answer. The resolver is installed BEFORE the
 * window-ready wait — a challenge parked for a slow window must still accept
 * an answer pulled through `lianxia:slider-pending`. A concurrent escalation
 * supersedes the earlier one (its caller resolves `null` and rethrows the
 * escalation instead of hanging forever).
 */
export const requestSlider: SliderRequest = async (challenge, rejected) => {
  if (state.resolver) {
    // One challenge at a time: leaving the earlier caller pending would hang
    // its SDK call forever.
    warn('lianxia', '[lianxia] slider request superseded')
    const earlier = state.resolver
    state.resolver = null
    state.displayed = null
    earlier(null)
    // The renderer may still be showing the superseded challenge — main owns
    // this dismissal, so push it (handbook §2.5 `lianxia:slider-dismiss`).
    sendToRenderer('lianxia:slider-dismiss', { reason: 'superseded' })
  }
  const answer = new Promise<SliderSolution | null>((resolve) => {
    state.resolver = resolve
  })
  await deliver(challenge, rejected)
  return answer
}

/** The challenge the renderer should be showing (parked or already pushed). */
export function getDisplayedChallenge(): SliderChallenge | null {
  return state.displayed
}

/**
 * Submit the renderer's answer. `false` means the payload did not answer the
 * displayed challenge (stale window, tampered payload) and the flow keeps
 * waiting; `null` closes the flow as cancelled.
 */
export function resolveSlider(value: unknown): boolean {
  const resolver = state.resolver
  if (!resolver) return false
  if (value === null) {
    state.resolver = null
    state.displayed = null
    resolver(null)
    return true
  }
  if (!isSliderSolutionFor(state.displayed, value)) return false
  state.resolver = null
  state.displayed = null
  resolver(value)
  return true
}

/** The user closed the challenge UI without solving it. */
export function cancelSlider(): boolean {
  return resolveSlider(null)
}

/**
 * Run an SDK call with slider escalation through the renderer bridge. Shared
 * by the startup hook and every IPC handler so a challenge can surface from
 * any flow.
 */
export function runWithSlider<T>(run: (solution?: SliderSolution) => Promise<T>): Promise<T> {
  return withSliderChallenge(run, requestSlider)
}
