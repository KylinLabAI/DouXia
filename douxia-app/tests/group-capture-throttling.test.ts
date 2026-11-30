// @vitest-environment jsdom
/**
 * TODO-029 — hidden vendor view must keep its renderer fully scheduled, and the
 * group capture must be observable end-to-end.
 *
 * Regression being pinned: the vendor BrowserView only disabled
 * `backgroundThrottling` under `isE2E`, so a production view detached from the
 * window (the normal state while the user talks to the assistant) was treated
 * as occluded: timers clamped, in-page sleeps stalled, and `scrapeProjectGroups`
 * never finished inside its 32s budget — the main process timed out with an
 * empty group list while every conversation was still mapped.
 *
 * Layers pinned here:
 *   - static wiring: `getOrCreateVendorView` sets `backgroundThrottling: false`
 *     unconditionally (no `isE2E ?` gate), sandbox rule untouched;
 *   - static wiring: `requestVendorGroups` logs the outgoing request (with its
 *     timeout) BEFORE `webContents.send('capture:list-groups')`;
 *   - behaviour: the preload logs the scrape start with the same budget that
 *     `scrapeProjectGroups` enforces, so "request never arrived" and "clamped
 *     mid-scrape" are distinguishable in the log.
 */
import { describe, it, expect, vi, beforeAll, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const appRoot = join(__dirname, '..')
const indexSrc = readFileSync(join(appRoot, 'src/main/index.ts'), 'utf8')
const requestSrc = readFileSync(join(appRoot, 'src/main/group-capture-request.ts'), 'utf8')

const env = vi.hoisted(() => ({
  clog: vi.fn(),
  on: vi.fn(),
  send: vi.fn(),
  scrapeProjectGroupsDetailed: vi.fn(),
  abortGroupScrape: vi.fn(),
}))

vi.mock('electron', () => ({ ipcRenderer: { on: env.on, send: env.send } }))
vi.mock('../src/shared/logger', () => ({
  setForwarder: vi.fn(),
  clog: env.clog,
  clogWarn: vi.fn(),
  clogError: vi.fn(),
}))
vi.mock('../src/shared/doubao-import', async (importOriginal) => {
  const actual = await importOriginal<typeof import('../src/shared/doubao-import')>()
  return {
    ...actual,
    abortGroupScrape: env.abortGroupScrape,
    scrapeProjectGroupsDetailed: env.scrapeProjectGroupsDetailed,
  }
})

import { DEFAULT_GROUP_SCRAPE_BUDGET_MS } from '../src/shared/doubao-import'

function handlerFor(channel: string): () => Promise<void> {
  const call = env.on.mock.calls.find((c) => c[0] === channel) as
    | [string, () => Promise<void>]
    | undefined
  if (!call) throw new Error(`preload did not register a handler for ${channel}`)
  return call[1]
}

describe('vendor view throttling (static wiring)', () => {
  it('disables background throttling on the vendor view unconditionally', () => {
    const start = indexSrc.indexOf('function getOrCreateVendorView')
    expect(start).toBeGreaterThan(-1)
    // Everything from the factory signature up to the view being registered.
    const viewOptions = indexSrc.slice(start, indexSrc.indexOf('vendorViews.set(vendorName, view)'))

    expect(viewOptions).toMatch(/backgroundThrottling:\s*false/)
    // The production path must not be gated behind the E2E flag any more.
    expect(viewOptions).not.toMatch(/isE2E\s*\?/)
    // Regression guard: the per-vendor sandbox rule is not part of this fix.
    expect(viewOptions).toMatch(/sandbox:\s*vendorName === 'yuanbao'/)
  })
})

describe('group capture observability (static wiring)', () => {
  it('logs the outgoing group request before sending it, with the wait timeout', () => {
    const start = requestSrc.indexOf('const settle: GroupCaptureResolver')
    expect(start).toBeGreaterThan(-1)
    const region = requestSrc.slice(start)

    // TODO-037: the requester was extracted from ipc.ts; the log/send order is
    // unchanged, only its home moved to the Electron-free module.
    const requestLogAt = region.search(/logger\?\.info\(`\[import\] group capture request dispatching[^`]*\$\{deps\.timeoutMs\}/)
    const sendAt = region.indexOf('deps.sendRequest()')
    expect(sendAt).toBeGreaterThan(-1)
    expect(requestLogAt).toBeGreaterThan(-1)
    expect(requestLogAt).toBeLessThan(sendAt)
  })
})

describe('preload group scrape start log', () => {
  beforeEach(() => {
    env.clog.mockClear()
    env.send.mockClear()
    env.scrapeProjectGroupsDetailed.mockReset()
  })

  beforeAll(async () => {
    await import('../src/preload/doubao-capture')
  })

  it('logs the scrape start with the scrape budget before scraping', async () => {
    env.scrapeProjectGroupsDetailed.mockResolvedValue({
      groups: [{ name: '项目 A', ids: ['c1'] }],
      status: 'ok',
      reason: null,
    })

    await handlerFor('capture:list-groups')()

    const startLog = env.clog.mock.calls.find(
      ([scope, msg]) => scope === 'doubao-capture' && /group scrape: start/.test(String(msg))
    )
    expect(startLog, 'group scrape start log missing').toBeTruthy()
    expect(String(startLog![1])).toContain(String(DEFAULT_GROUP_SCRAPE_BUDGET_MS))

    // The start log must land before the scrape is kicked off, otherwise it
    // cannot prove the request arrived prior to a clamped timer.
    expect(env.clog.mock.invocationCallOrder[0]).toBeLessThan(
      env.scrapeProjectGroupsDetailed.mock.invocationCallOrder[0]
    )
    expect(env.scrapeProjectGroupsDetailed).toHaveBeenCalledTimes(1)
    expect(env.send).toHaveBeenCalledWith('capture:groups-result', {
      groups: [{ name: '项目 A', ids: ['c1'] }],
      status: 'ok',
      reason: null,
    })
  })
})
