/**
 * Handbook §8 regression pin — 会话持久化 (plan T9).
 *
 * Matrix row: 跨进程/跨整机重启 — 同一 `userId`、`isAnonymous` 不回退、
 * 匿名数零新增. The Rust core owns the persisted session; DouXia's seam is
 * `session.ts`: it must (a) hand the SAME persisted deviceSn to
 * `SessionManager.ensureAnonymousSession` on every launch so the core restores
 * instead of re-registering, (b) surface the restored view unchanged, and
 * (c) never throw on transient failure (degrade to the persisted view).
 *
 * The SDK is faked with the core's documented contract: `ensureAnonymousSession`
 * re-registers ONLY when no valid session is persisted in the shared storage;
 * a restart is simulated by resetting the app-side context cache (a new
 * process) while the fake "core storage" keeps its state.
 */
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import type { SessionView } from '@lianxia/sdk'

interface FakeCoreState {
  /** Device record persisted in the core storage (survives "restarts"). */
  deviceSn: string
  /** Session persisted in the core storage; `null` = fresh install. */
  session: SessionView | null
  /** How many times the core REGISTERED a new anonymous identity. */
  registrations: number
  /** Every deviceSn the app handed to `ensureAnonymousSession`. */
  ensureDeviceSns: string[]
  /** Constructed fake managers, so tests can rewire their behaviour. */
  sessions: Array<{ ensure: ReturnType<typeof vi.fn>; getView: ReturnType<typeof vi.fn> }>
  /** Constructed fake clients (to assert release on identity change). */
  clients: Array<{ disposed: boolean }>
}

const core: FakeCoreState = {
  deviceSn: 'sn-persist-1',
  session: null,
  registrations: 0,
  ensureDeviceSns: [],
  sessions: [],
  clients: [],
}

vi.mock('@lianxia/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lianxia/sdk')>()
  class FakeClient {
    constructor() {
      core.clients.push({ disposed: false })
    }
    dispose(): void {
      core.clients[core.clients.length - 1]!.disposed = true
    }
  }
  class FakeDeviceIdentity {
    async getOrCreate(): Promise<{ deviceSn: string; storageKind: string }> {
      return { deviceSn: core.deviceSn, storageKind: 'keychain' }
    }
    deriveFingerprint(input: { platform: string; deviceSn: string }): string {
      return `lx1-${input.platform}-${input.deviceSn}`
    }
  }
  class FakeSessionManager {
    // The app calls `session.ensureAnonymousSession(deviceSn, osType, solution)`
    // — the SDK seam that restores the persisted session (idempotent in the core).
    ensureAnonymousSession = vi.fn(async (deviceSn: string): Promise<SessionView> => {
      core.ensureDeviceSns.push(deviceSn)
      if (core.session) return core.session // restore: no new anonymous identity
      core.registrations += 1
      core.session = { state: 'anonymous', isAnonymous: true, userId: 'anon-1' } as SessionView
      return core.session
    })
    getView = vi.fn((): SessionView | null => core.session)
    constructor() {
      core.sessions.push({ ensure: this.ensureAnonymousSession, getView: this.getView })
    }
  }
  return {
    ...actual,
    LianXiaClient: FakeClient,
    DeviceIdentity: FakeDeviceIdentity,
    SessionManager: FakeSessionManager,
    MemoryStorage: class {},
    createPlatformKeychainStorage: () => ({}),
  }
})

import {
  ensureAnonymousSession,
  getSessionContext,
  osType,
  resetSessionContext,
  type LianXiaIdentity,
} from '../src/main/lianxia/session'

const ID: LianXiaIdentity = {
  baseUrl: 'https://fake.example/api/v1',
  appId: 'app-session-1',
  publicKeyHex: 'ab'.repeat(32),
  appSlug: 'douxia',
  enabled: true,
}

beforeEach(() => {
  resetSessionContext()
  core.session = null
  core.registrations = 0
  core.ensureDeviceSns = []
  core.sessions = []
  core.clients = []
})

afterEach(() => {
  resetSessionContext()
})

describe('session persistence (handbook §8 会话持久化)', () => {
  it('restart keeps the same userId, isAnonymous does not regress, zero new anonymous', async () => {
    // Launch 1: fresh install — the core registers ONE anonymous identity.
    const first = await ensureAnonymousSession(ID)
    expect(first?.userId).toBe('anon-1')
    expect(first?.isAnonymous).toBe(true)
    expect(core.registrations).toBe(1)

    // Restart: a new process rebuilds the app-side context, the core storage
    // persists — the SAME deviceSn must be handed over so the core restores.
    resetSessionContext()
    const second = await ensureAnonymousSession(ID)
    expect(second?.userId).toBe('anon-1') // same userId
    expect(second?.isAnonymous).toBe(true) // no regression
    expect(core.registrations).toBe(1) // zero new anonymous identities
    expect(core.ensureDeviceSns).toEqual(['sn-persist-1', 'sn-persist-1'])
  })

  it('hands the persisted deviceSn (not a minted one) to the core on every launch', async () => {
    await ensureAnonymousSession(ID)
    resetSessionContext()
    await ensureAnonymousSession(ID)
    for (const sn of core.ensureDeviceSns) expect(sn).toBe(core.deviceSn)
  })

  it('degrades to the persisted view when the session call fails (startup never blocked)', async () => {
    await ensureAnonymousSession(ID)
    resetSessionContext()
    // Network failure on the restored session: the app must return the
    // persisted view instead of throwing or re-registering.
    core.sessions[core.sessions.length - 1]!.ensure.mockRejectedValueOnce(new Error('network down'))
    const view = await ensureAnonymousSession(ID)
    expect(view?.userId).toBe('anon-1')
    expect(core.registrations).toBe(1)
  })

  it('rethrows a slider escalation (the caller drives the CAPTCHA), leaving state untouched', async () => {
    const slider = Object.assign(new Error('slider challenge required'), { name: 'SliderRequiredError' })
    getSessionContext(ID) // construct the app-side context first
    core.sessions[0]!.ensure.mockRejectedValueOnce(slider)
    await expect(ensureAnonymousSession(ID)).rejects.toBe(slider)
    expect(core.registrations).toBe(0)
  })

  it('constructs nothing for a disabled or unprovisioned identity', async () => {
    expect(getSessionContext({ ...ID, enabled: false })).toBeNull()
    expect(getSessionContext({ ...ID, appId: '' })).toBeNull()
    expect(getSessionContext({ ...ID, baseUrl: '' })).toBeNull()
    expect(core.clients).toEqual([])
    expect(await ensureAnonymousSession({ ...ID, enabled: false })).toBeNull()
  })

  it('reuses the cached context for the same identity; an identity change releases the old one', () => {
    const a = getSessionContext(ID)
    const b = getSessionContext(ID)
    expect(b).toBe(a) // one process-wide SDK context per (baseUrl, appId)
    expect(core.clients).toHaveLength(1)

    const changed = getSessionContext({ ...ID, appId: 'app-other' })
    expect(changed).not.toBeNull()
    expect(core.clients).toHaveLength(2)
    expect(core.clients[0]!.disposed).toBe(true) // singleton guard: old client released
  })

  it('maps process.platform onto the SDK platform token (registration vocabulary, L56)', () => {
    expect(osType('darwin')).toBe('macos')
    expect(osType('win32')).toBe('windows')
    expect(osType('linux')).toBe('linux')
  })
})
