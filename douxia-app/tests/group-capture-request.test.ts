/**
 * TODO-037 — behavioural coverage for the view-state gate, timeout and cancel
 * reasons of the Doubao group-capture request (regression review round 1 #2).
 */
import { describe, it, expect } from 'vitest'
import {
  createGroupCaptureRequest,
  type GroupCaptureResolver,
} from '../src/main/group-capture-request'

function harness(state = 'ready', destroyed = false) {
  let resolver: GroupCaptureResolver | null = null
  const aborts: string[] = []
  const sends: string[] = []
  const request = createGroupCaptureRequest({
    viewState: { state },
    isViewDestroyed: () => destroyed,
    sendRequest: () => { sends.push('capture:list-groups') },
    abort: (reason) => aborts.push(reason),
    registerResolver: (fn) => { resolver = fn },
    timeoutMs: 30,
  })
  return {
    request,
    aborts,
    sends,
    resolver: (): GroupCaptureResolver => {
      if (!resolver) throw new Error('no resolver registered')
      return resolver
    },
  }
}

describe('createGroupCaptureRequest (TODO-037)', () => {
  for (const state of ['loading', 'failed']) {
    it(`skips the scrape when the view is ${state} (VIEW_NOT_READY)`, async () => {
      const h = harness(state)
      const result = await h.request()
      expect(result).toEqual({ groups: [], status: 'unavailable', reason: 'VIEW_NOT_READY' })
      expect(h.sends).toEqual([])
    })
  }

  it('does not dispatch when the view was destroyed', async () => {
    const h = harness('ready', true)
    const result = await h.request()
    expect(result.status).toBe('unavailable')
    expect(result.reason).toBe('VIEW_NOT_READY')
    expect(h.sends).toEqual([])
  })

  it('accepts a detailed success payload from the preload', async () => {
    const h = harness()
    const pending = h.request()
    h.resolver()({
      groups: [{ name: '项目 A', ids: ['c1', 'c2'] }],
      status: 'ok',
      reason: null,
    })
    const result = await pending
    expect(result).toMatchObject({ status: 'ok', reason: null })
    expect(result.groups[0].name).toBe('项目 A')
    expect(h.sends).toEqual(['capture:list-groups'])
  })

  it('preserves a scrape reason from the preload', async () => {
    const h = harness()
    const pending = h.request()
    h.resolver()({ groups: [], status: 'unavailable', reason: 'NO_PROJECT_SECTION' })
    await expect(pending).resolves.toMatchObject({
      status: 'unavailable', reason: 'NO_PROJECT_SECTION',
    })
  })

  it('preserves DOM_NOT_READY so the main process can retry after attach', async () => {
    const h = harness()
    const pending = h.request()
    h.resolver()({ groups: [], status: 'unavailable', reason: 'DOM_NOT_READY' })
    await expect(pending).resolves.toMatchObject({
      status: 'unavailable', reason: 'DOM_NOT_READY',
    })
  })

  it('times out a stalled scrape and aborts the in-page work', async () => {
    const h = harness()
    const result = await h.request()
    expect(result).toMatchObject({ status: 'unavailable', reason: 'TIMEOUT' })
    expect(h.aborts).toEqual(['timeout'])
    expect(h.sends).toEqual(['capture:list-groups'])
  })

  it('reports CANCELLED when Stop settles the pending request', async () => {
    const h = harness()
    const pending = h.request()
    h.resolver()(null, 'CANCELLED')
    await expect(pending).resolves.toMatchObject({
      status: 'unavailable', reason: 'CANCELLED',
    })
    // The cancel path must not later fire the timeout/abort.
    await new Promise((resolve) => setTimeout(resolve, 60))
    expect(h.aborts).toEqual([])
  })
})
