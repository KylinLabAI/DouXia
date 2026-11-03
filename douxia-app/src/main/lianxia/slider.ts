/**
 * lianxia/slider.ts — DouXia side of the SDK's slider escalation (LianXia
 * TODO-019), ported from FaXia `src/core/lianxia/slider.ts`.
 *
 * The SDK owns the challenge/verification contract: an escalated call rejects
 * with `SliderRequiredError` carrying the challenge, and the caller retries the
 * SAME call with the trajectory the user produced. This module owns the flow
 * around that contract:
 *   1. ask for a solution (renderer IPC in the app, a test double in tests)
 *      whenever a call escalates;
 *   2. retry the call with that solution;
 *   3. when the server rejects the trajectory/position, call the SDK again
 *      WITHOUT a solution so a fresh challenge is issued (a challenge token is
 *      one-time use), and tell the UI the previous attempt was rejected;
 *   4. when the user cancels, rethrow the escalation instead of swallowing it.
 *
 * The challenge currently on screen is exposed here so the Account page can
 * show that a verification is pending: the flow lives in the main process, so
 * this module — not a renderer store — is the single source of truth.
 */
import { SliderRequiredError, type SliderChallenge, type SliderSolution } from '@lianxia/sdk'
import { info, warn } from '../../shared/logger'

/**
 * The challenge carried by a slider escalation, or `null` for any other error.
 *
 * `SliderRequiredError` is the only structured outcome of this kind; every
 * other failure is unrelated and must propagate untouched.
 */
export function sliderChallengeOf(error: unknown): SliderChallenge | null {
  return error instanceof SliderRequiredError ? error.challenge : null
}

/**
 * True when the server rejected a submitted solution (position mismatch or a
 * trajectory the anti-script analysis refused) rather than escalating again.
 *
 * The SDK's FFI layer normalizes this rejection to a forbidden/`server` error
 * whose message keeps the server wording ("Slider verification failed: …"), so
 * the message is the only discriminator available.
 */
export function isSliderVerificationRejected(error: unknown): boolean {
  if (!(error instanceof Error)) return false
  return /slider verification failed/i.test(error.message)
}

/**
 * Asks the user to solve one challenge. Resolves `null` when the user cancels.
 * `rejected` is true when the previous submission failed verification and this
 * is the replacement challenge.
 */
export type SliderRequest = (
  challenge: SliderChallenge,
  rejected: boolean,
) => Promise<SliderSolution | null>

let pending: SliderChallenge | null = null

/**
 * Why the server refused the last submitted solution.
 *
 * The renderer only says "not accepted"; without the discriminator the user
 * cannot tell an imprecise landing from a drag the anti-script analysis
 * rejected. Carries the server's own wording for logs and a coarse kind the
 * renderer turns into guidance.
 */
export type SliderRejectionKind = 'position' | 'trajectory' | 'other'

export interface SliderRejection {
  kind: SliderRejectionKind
  /** The server's wording, kept verbatim for logs. */
  message: string
}

let lastRejection: SliderRejection | null = null

/** The reason for the most recent rejected solution, or `null`. */
export function getLastSliderRejection(): SliderRejection | null {
  return lastRejection
}

function classifySliderRejection(error: unknown): SliderRejection {
  const message = error instanceof Error ? error.message : String(error)
  const kind: SliderRejectionKind = /position mismatch/i.test(message)
    ? 'position'
    : /suspicious trajectory/i.test(message)
      ? 'trajectory'
      : 'other'
  return { kind, message }
}

/** The challenge currently waiting for a solution, or `null`. */
export function getPendingSliderChallenge(): SliderChallenge | null {
  return pending
}

/** Test-only: drop a challenge left behind by an interrupted flow. */
export function resetPendingSliderChallenge(): void {
  pending = null
  lastRejection = null
}

/**
 * Validate a solution submitted by the renderer before it reaches the SDK.
 *
 * The renderer is untrusted: `user_x` / `original_width` / `display_width` are
 * the coordinate frame the server rescales against, so they must be consistent
 * with the challenge the main process is actually waiting on (token binding +
 * the challenge's authoring width). Values are also bounded, so a malformed
 * payload is rejected here instead of being sent to the server.
 */
export function isSliderSolutionFor(
  challenge: SliderChallenge | null,
  value: unknown,
): value is SliderSolution {
  const v = value as SliderSolution | null | undefined
  if (!v || typeof v.token !== 'string' || !Array.isArray(v.track) || v.track.length === 0) {
    return false
  }
  if (challenge && (v.token !== challenge.token || v.original_width !== challenge.image_width)) {
    return false
  }
  if (!Number.isFinite(v.user_x) || !Number.isFinite(v.original_width) || !Number.isFinite(v.display_width)) {
    return false
  }
  if (v.display_width <= 0 || v.original_width <= 0 || v.user_x < 0 || v.user_x > v.display_width) {
    return false
  }
  return v.track.every((p) => Number.isFinite(p?.t) && Number.isFinite(p?.x) && Number.isFinite(p?.y))
}

/**
 * Run an SDK call, resolving any slider escalation through `request`.
 *
 * `run` is the SDK call itself; it is retried with the solved trajectory, and
 * again without one after a rejected submission so the SDK requests a new
 * challenge. Any non-slider failure propagates unchanged.
 */
export async function withSliderChallenge<T>(
  run: (solution?: SliderSolution) => Promise<T>,
  request: SliderRequest,
): Promise<T> {
  let solution: SliderSolution | undefined
  let rejected = false
  for (;;) {
    try {
      const result = await run(solution)
      lastRejection = null
      if (solution) info('lianxia', '[lianxia] slider verification accepted')
      return result
    } catch (e) {
      const challenge = sliderChallengeOf(e)
      if (!challenge) {
        // A rejected solution leaves no challenge to solve; re-running without
        // one makes the SDK ask the server for a fresh challenge.
        if (solution && isSliderVerificationRejected(e)) {
          // Keep the server's reason both in the log and for the renderer: the
          // user needs to know whether to re-aim or to drag more naturally.
          lastRejection = classifySliderRejection(e)
          warn('lianxia', '[lianxia] slider verification rejected — requesting a new challenge', {
            reason: lastRejection.message,
            kind: lastRejection.kind,
          })
          solution = undefined
          rejected = true
          continue
        }
        throw e
      }
      info('lianxia', '[lianxia] slider challenge required', {
        rejected,
        imageWidth: challenge.image_width,
      })
      pending = challenge
      let next: SliderSolution | null
      try {
        next = await request(challenge, rejected)
      } finally {
        pending = null
      }
      if (!next) {
        info('lianxia', '[lianxia] slider challenge cancelled')
        lastRejection = null
        throw e
      }
      solution = next
    }
  }
}
