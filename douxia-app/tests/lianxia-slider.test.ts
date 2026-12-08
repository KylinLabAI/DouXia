/**
 * LianXia slider escalation — the App-side flow (`withSliderChallenge`) and
 * the renderer bridge (plan Phase E).
 *
 * The SDK contract: an escalated call rejects with `SliderRequiredError`
 * carrying the challenge; the caller retries the SAME call with the solved
 * trajectory; a rejected solution is re-escalated WITHOUT a solution so a
 * fresh challenge is issued (a challenge token is one-time use). These tests
 * pin that loop, the validation of renderer-submitted solutions, and the
 * bridge's promise wiring + parked delivery.
 */
import { describe, it, expect, beforeAll, beforeEach, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { fileURLToPath } from 'node:url'
import {
  sliderChallengeOf,
  isSliderVerificationRejected,
  isSliderSolutionFor,
  withSliderChallenge,
  getLastSliderRejection,
  resetPendingSliderChallenge,
  type SliderRequest,
} from '../src/main/lianxia/slider'
import {
  configureSliderBridge,
  requestSlider,
  resolveSlider,
  cancelSlider,
  getDisplayedChallenge,
  runWithSlider,
} from '../src/main/lianxia/slider-bridge'

function makeChallenge(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    token: 'tok-1',
    bg_base64: 'bg',
    slider_base64: 'piece',
    target_y: 40,
    image_width: 320,
    ...overrides,
  }
}

function makeSolution(overrides: Partial<Record<string, unknown>> = {}) {
  return {
    token: 'tok-1',
    user_x: 150,
    original_width: 320,
    display_width: 300,
    track: [{ t: 10, x: 5, y: 0 }],
    ...overrides,
  }
}

/** A SliderRequest that resolves with queued answers, counting the calls. */
function makeRequest(answers: Array<Record<string, unknown> | null>): SliderRequest & { calls: number } {
  const wrapped = Object.assign(
    async (_challenge: unknown, _rejected: boolean) => {
      wrapped.calls += 1
      return answers.shift() ?? null
    },
    { calls: 0 },
  )
  return wrapped as SliderRequest & { calls: number }
}

let SliderRequiredError: typeof import('@lianxia/sdk').SliderRequiredError

beforeAll(async () => {
  // Load the native SDK binding once before the timed flows. A dynamic import
  // inside each escalation made the first `vi.waitFor` timing-sensitive under
  // a fully loaded unit-test worker.
  ;({ SliderRequiredError } = await import('@lianxia/sdk'))
})

async function escalateWith(challenge: unknown): Promise<never> {
  throw new SliderRequiredError(challenge as never)
}

describe('sliderChallengeOf / isSliderVerificationRejected', () => {
  it('extracts the challenge only from SliderRequiredError', () => {
    expect(sliderChallengeOf(new Error('boom'))).toBeNull()
    expect(sliderChallengeOf(null)).toBeNull()
  })

  it('recognizes the server rejection wording', async () => {
    expect(
      isSliderVerificationRejected(new Error('HTTP 403 from server: Slider verification failed: position mismatch')),
    ).toBe(true)
    expect(isSliderVerificationRejected(new Error('Slider verification failed: suspicious trajectory'))).toBe(true)
    expect(isSliderVerificationRejected(new Error('network down'))).toBe(false)
    expect(isSliderVerificationRejected(null)).toBe(false)
  })
})

describe('isSliderSolutionFor — renderer payload validation', () => {
  const challenge = makeChallenge()

  it('accepts a well-formed solution bound to the displayed challenge', () => {
    expect(isSliderSolutionFor(challenge, makeSolution())).toBe(true)
  })

  it('rejects malformed / unbound payloads', () => {
    expect(isSliderSolutionFor(challenge, null)).toBe(false)
    expect(isSliderSolutionFor(challenge, undefined)).toBe(false)
    // Token/width binding: the solution must answer THIS challenge.
    expect(isSliderSolutionFor(challenge, makeSolution({ token: 'tok-2' }))).toBe(false)
    expect(isSliderSolutionFor(challenge, makeSolution({ original_width: 640 }))).toBe(false)
    // Bounds and finiteness.
    expect(isSliderSolutionFor(challenge, makeSolution({ user_x: -1 }))).toBe(false)
    expect(isSliderSolutionFor(challenge, makeSolution({ user_x: 300.5, display_width: 300 }))).toBe(false)
    expect(isSliderSolutionFor(challenge, makeSolution({ display_width: 0 }))).toBe(false)
    expect(isSliderSolutionFor(challenge, makeSolution({ track: [] }))).toBe(false)
    expect(isSliderSolutionFor(challenge, makeSolution({ track: [{ t: 'x', x: 1, y: 1 }] }))).toBe(false)
    // Without a displayed challenge only shape is checked.
    expect(isSliderSolutionFor(null, makeSolution())).toBe(true)
  })
})

describe('withSliderChallenge — escalation loop', () => {
  beforeEach(() => {
    resetPendingSliderChallenge()
  })

  it('retries the same call with the solved solution', async () => {
    const solution = makeSolution()
    const calls: Array<unknown> = []
    const run = async (s?: unknown): Promise<string> => {
      calls.push(s)
      if (calls.length === 1) await escalateWith(makeChallenge())
      return 'done'
    }
    const request = makeRequest([solution])
    await expect(withSliderChallenge(run, request)).resolves.toBe('done')
    expect(calls).toEqual([undefined, solution])
    expect(request.calls).toBe(1)
    expect(getLastSliderRejection()).toBeNull()
  })

  it('requests a FRESH challenge after a rejected solution (no solution on the retry)', async () => {
    const solution1 = makeSolution({ user_x: 10 })
    const solution2 = makeSolution({ user_x: 150 })
    const calls: Array<unknown> = []
    let escalations = 0
    const run = async (s?: unknown): Promise<string> => {
      calls.push(s)
      if (s === undefined) {
        escalations += 1
        await escalateWith(makeChallenge({ token: `t${escalations}` }))
      }
      if (s === solution1) throw new Error('HTTP 403 from server: Slider verification failed: position mismatch')
      return 'done'
    }
    // The rejection is only observable WHILE the fresh challenge is open —
    // success (and cancel alike) clear it. Probe it inside the request.
    const requests: Array<{ rejected: boolean; rejection: unknown }> = []
    const answers = [solution1, solution2]
    let answerIndex = 0
    const request: SliderRequest = async (_challenge, rejected) => {
      requests.push({ rejected, rejection: getLastSliderRejection() })
      return answers[answerIndex++] ?? null
    }
    await expect(withSliderChallenge(run, request)).resolves.toBe('done')
    // Call order: no-solution (escalate t1) → solution1 (rejected) →
    // no-solution again (fresh challenge t2) → solution2 (accepted).
    expect(calls).toEqual([undefined, solution1, undefined, solution2])
    expect(requests).toHaveLength(2)
    expect(requests[0]).toEqual({ rejected: false, rejection: null })
    expect(requests[1]!.rejected).toBe(true)
    expect(requests[1]!.rejection).toMatchObject({ kind: 'position' })
    // Eventual success clears the rejection for the next flow.
    expect(getLastSliderRejection()).toBeNull()
  })

  it('rethrows the escalation when the user cancels', async () => {
    const run = async (): Promise<string> => escalateWith(makeChallenge())
    const request = makeRequest([null])
    await expect(withSliderChallenge(run, request)).rejects.toThrow()
    expect(request.calls).toBe(1)
  })

  it('propagates non-slider errors untouched', async () => {
    const run = async (): Promise<string> => {
      throw new Error('network down')
    }
    const request = makeRequest([makeSolution()])
    await expect(withSliderChallenge(run, request)).rejects.toThrow('network down')
    expect(request.calls).toBe(0)
  })
})

describe('slider-bridge — promise wiring and parked delivery', () => {
  beforeEach(() => {
    resetPendingSliderChallenge()
    // The bridge keeps its resolver/displayed challenge at module scope; a
    // failed test must not leak that pending flow into the next one.
    cancelSlider()
  })

  interface FakeWindow {
    isDestroyed: () => boolean
    webContents: {
      isLoading: () => boolean
      sent: Array<{ channel: string; payload: unknown }>
      send: (channel: string, payload: unknown) => void
    }
  }

  function makeWindow(): FakeWindow {
    const win: FakeWindow = {
      isDestroyed: () => false,
      webContents: { isLoading: () => false, sent: [], send: () => {} },
    }
    win.webContents.send = (channel: string, payload: unknown) => {
      win.webContents.sent.push({ channel, payload })
    }
    return win
  }

  it('pushes the challenge and resolves with the validated solution', async () => {
    const win = makeWindow()
    configureSliderBridge({
      getWindow: () => win,
      waitForWindowReady: async () => true,
    })
    const challenge = makeChallenge()
    const solution = makeSolution()
    const flow = runWithSlider(async (s?: unknown) => {
      if (!s) await escalateWith(challenge)
      return s
    })
    await vi.waitFor(() => {
      expect(win.webContents.sent).toHaveLength(1)
    })
    expect(win.webContents.sent[0]!.channel).toBe('lianxia:slider-challenge')
    expect(getDisplayedChallenge()).toEqual(challenge)
    // A wrong payload does not resolve the flow.
    expect(resolveSlider(makeSolution({ token: 'wrong' }))).toBe(false)
    expect(resolveSlider(makeSolution())).toBe(true)
    await expect(flow).resolves.toEqual(solution)
    expect(getDisplayedChallenge()).toBeNull()
  })

  it('parks the delivery when the window is not ready; the parked challenge stays exposed', async () => {
    const win = makeWindow()
    configureSliderBridge({
      getWindow: () => win,
      waitForWindowReady: async () => false,
    })
    const challenge = makeChallenge()
    const flow = withSliderChallenge(
      async () => escalateWith(challenge),
      requestSlider,
    ).catch(() => 'cancelled')
    // Window never becomes ready → the push never happens, but the challenge
    // is displayed (the `lianxia:slider-pending` probe serves it).
    await vi.waitFor(() => {
      expect(getDisplayedChallenge()).toEqual(challenge)
    })
    expect(win.webContents.sent).toHaveLength(0)
    expect(cancelSlider()).toBe(true)
    await expect(flow).resolves.toBe('cancelled')
    expect(getDisplayedChallenge()).toBeNull()
  })

  it('cancel resolves the request with null and the flow rethrows', async () => {
    const win = makeWindow()
    configureSliderBridge({
      getWindow: () => win,
      waitForWindowReady: async () => true,
    })
    const challenge = makeChallenge()
    const flow = withSliderChallenge(
      async () => escalateWith(challenge),
      requestSlider,
    )
    await vi.waitFor(() => {
      expect(win.webContents.sent).toHaveLength(1)
    })
    expect(cancelSlider()).toBe(true)
    await expect(flow).rejects.toThrow()
  })

  it('supersedes an earlier unresolved request instead of hanging it', async () => {
    const win = makeWindow()
    configureSliderBridge({
      getWindow: () => win,
      waitForWindowReady: async () => true,
    })
    const first = withSliderChallenge(
      async () => escalateWith(makeChallenge({ token: 't1' })),
      requestSlider,
    ).catch(() => 'cancelled-1')
    await vi.waitFor(() => {
      expect(win.webContents.sent).toHaveLength(1)
    })
    const second = withSliderChallenge(
      async () => escalateWith(makeChallenge({ token: 't2' })),
      requestSlider,
    ).catch(() => 'cancelled-2')
    await vi.waitFor(() => {
      expect(win.webContents.sent.filter((m) => m.channel === 'lianxia:slider-challenge')).toHaveLength(2)
    })
    // Main-initiated dismissal (handbook §2.5): the superseded challenge may
    // still be on screen — the renderer is told to dismiss it.
    await vi.waitFor(() => {
      expect(win.webContents.sent.some((m) => m.channel === 'lianxia:slider-dismiss')).toBe(true)
    })
    const dismiss = win.webContents.sent.find((m) => m.channel === 'lianxia:slider-dismiss')!
    expect(dismiss.payload).toEqual({ reason: 'superseded' })
    // The first flow's resolver was superseded with `null` → its SDK call
    // rethrows the escalation instead of hanging forever.
    await expect(first).resolves.toBe('cancelled-1')
    expect(getDisplayedChallenge()?.token).toBe('t2')
    expect(cancelSlider()).toBe(true)
    await expect(second).resolves.toBe('cancelled-2')
  })

  it('does not push slider-dismiss when no earlier request is superseded', async () => {
    const win = makeWindow()
    configureSliderBridge({
      getWindow: () => win,
      waitForWindowReady: async () => true,
    })
    const flow = withSliderChallenge(
      async () => escalateWith(makeChallenge({ token: 'solo' })),
      requestSlider,
    )
    await vi.waitFor(() => {
      expect(win.webContents.sent).toHaveLength(1)
    })
    expect(win.webContents.sent.every((m) => m.channel !== 'lianxia:slider-dismiss')).toBe(true)
    expect(cancelSlider()).toBe(true)
    await expect(flow).rejects.toThrow()
  })
})

describe('SliderChallenge.vue accessibility contract (§6.7)', () => {
  // The repo has no component-mount test rig; the a11y contract is pinned the
  // same way as UpdateNotice: static assertions over the template source.
  const template = readFileSync(
    fileURLToPath(new URL('../src/renderer/src/components/SliderChallenge.vue', import.meta.url)),
    'utf8',
  )

  it('renders a true modal dialog labelled by its title', () => {
    expect(template).toMatch(/role="dialog"/)
    expect(template).toMatch(/aria-modal="true"/)
    expect(template).toMatch(/aria-labelledby="slider-challenge-title"/)
    expect(template).toMatch(/id="slider-challenge-title"/)
  })

  it('gives both puzzle images an alt text', () => {
    expect(template).toMatch(/class="slider-bg"[^>]*alt="[^"]+"/)
    expect(template).toMatch(/class="slider-piece"[\s\S]{0,200}?alt="[^"]+"/)
  })

  it('closes via a real focusable button with an aria-label', () => {
    expect(template).toMatch(/<button[^>]*class="slider-close"/)
    expect(template).toMatch(/aria-label="关闭安全验证"/)
    // The old non-focusable icon-only click target must be gone.
    expect(template).not.toMatch(/<el-icon[^>]*@click="cancel"/)
  })

  it('clears the overlay when the main process pushes slider-dismiss (§2.5)', () => {
    expect(template).toMatch(/onSliderDismiss\(/)
  })
})

describe('Electron security settings + slider-dismiss wiring (handbook §2.5)', () => {
  const mainIndex = readFileSync(
    fileURLToPath(new URL('../src/main/index.ts', import.meta.url)),
    'utf8',
  )
  const preload = readFileSync(
    fileURLToPath(new URL('../src/preload/index.ts', import.meta.url)),
    'utf8',
  )

  it('declares contextIsolation:true and nodeIntegration:false explicitly (not default-relied)', () => {
    expect(mainIndex).toMatch(/contextIsolation:\s*true/)
    expect(mainIndex).toMatch(/nodeIntegration:\s*false/)
  })

  it('exposes the slider-dismiss event through the single preload bridge (unsubscribe returned)', () => {
    expect(preload).toMatch(/onSliderDismiss:\s*\(cb:/)
    expect(preload).toMatch(/ipcRenderer\.on\('lianxia:slider-dismiss', l\)/)
    expect(preload).toMatch(/ipcRenderer\.removeListener\('lianxia:slider-dismiss', l\)/)
  })
})
