import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  registerAnonymousFlow,
  readAccountStatus,
  refreshProfile,
  logout,
  oauthCallback,
  oauthAuthorizeUrl,
  emptyStatus,
  LIANXIA_SETTING_ANON_USER,
  LIANXIA_SETTING_USER_PROFILE,
} from '../src/main/lianxia/auth'
import type { AuthStore } from '../src/main/lianxia/auth'
import type { LianXiaIdentity } from '../src/main/lianxia/session'

/**
 * LianXia Phase 2 — pure-unit coverage for the SDK-backed auth facade
 * (anonymous registration, OAuth login/logout, cached profile display).
 *
 * The SDK session manager is mocked: the real one is a native (koffi) core,
 * so these tests exercise only DouXia's mapping/caching logic.
 */
vi.mock('../src/main/lianxia/session', () => ({
  ensureAnonymousSession: vi.fn(),
  getCurrentSessionView: vi.fn(() => null),
  getSessionContext: vi.fn(() => null),
}))

import * as session from '../src/main/lianxia/session'

const ID: LianXiaIdentity = {
  baseUrl: 'https://fake.example/api/v1',
  appId: 'app-1',
  publicKeyHex: 'a',
  appSlug: 'douxia',
}

/** In-memory settings store (mimics the DB-backed settings accessor). */
class StubStore implements AuthStore {
  private map = new Map<string, string>()
  getSetting(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  setSetting(key: string, value: string): void {
    this.map.set(key, value)
  }
}

/** Fake SDK `SessionContext` with just the session-manager surface auth.ts uses. */
function fakeCtx(overrides: Record<string, unknown> = {}) {
  return {
    client: {},
    device: {},
    session: {
      getView: vi.fn(() => ({ state: 'anonymous', userId: 'u-anon' })),
      oauthAuthorizeUrl: vi.fn(async () => 'https://auth.example/authorize'),
      handleCallback: vi.fn(async () => ({ state: 'authenticated', userId: 'u-oauth' })),
      getCurrentUser: vi.fn(async () => ({ id: 'u-oauth', display_name: '张三', email: 'a@b.c' })),
      logout: vi.fn(async () => undefined),
      ...overrides,
    },
  }
}

const mocked = session as unknown as {
  ensureAnonymousSession: ReturnType<typeof vi.fn>
  getCurrentSessionView: ReturnType<typeof vi.fn>
  getSessionContext: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  vi.clearAllMocks()
  mocked.ensureAnonymousSession.mockResolvedValue(null)
  mocked.getCurrentSessionView.mockReturnValue(null)
  mocked.getSessionContext.mockReturnValue(null)
})

describe('lianxia anonymous registration', () => {
  it('degrades to false when the app is not provisioned', async () => {
    const store = new StubStore()
    expect(await registerAnonymousFlow(null, store)).toBe(false)
    expect(store.getSetting(LIANXIA_SETTING_ANON_USER)).toBeNull()
    expect(mocked.ensureAnonymousSession).not.toHaveBeenCalled()
  })

  it('reuses the core anonymous session instead of minting a duplicate', async () => {
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_ANON_USER, JSON.stringify({ user_id: 'u-anon' }))
    // The core returns the restored session for the same user (idempotent ensure).
    mocked.ensureAnonymousSession.mockResolvedValue({ state: 'anonymous', userId: 'u-anon' })
    expect(await registerAnonymousFlow(ID, store)).toBe(true)
    expect(store.getSetting(LIANXIA_SETTING_ANON_USER)).toBe(JSON.stringify({ user_id: 'u-anon' }))
  })

  it('persists only the non-secret user_id on success (no token)', async () => {
    const store = new StubStore()
    mocked.ensureAnonymousSession.mockResolvedValue({ state: 'anonymous', userId: 'u-anon' })
    expect(await registerAnonymousFlow(ID, store)).toBe(true)
    expect(store.getSetting(LIANXIA_SETTING_ANON_USER)).toBe(JSON.stringify({ user_id: 'u-anon' }))
  })

  it('propagates a slider escalation so the caller can solve it', async () => {
    const slider = Object.assign(new Error('slider challenge required'), { name: 'SliderRequiredError' })
    mocked.ensureAnonymousSession.mockRejectedValue(slider)
    await expect(registerAnonymousFlow(ID, new StubStore())).rejects.toBe(slider)
  })

  it('degrades to false (offline) without corrupting state', async () => {
    const store = new StubStore()
    mocked.ensureAnonymousSession.mockResolvedValue(null)
    expect(await registerAnonymousFlow(ID, store)).toBe(false)
    expect(store.getSetting(LIANXIA_SETTING_ANON_USER)).toBeNull()
  })
})

describe('lianxia account status', () => {
  it('returns the empty status before any identity exists', () => {
    expect(readAccountStatus(new StubStore())).toEqual(emptyStatus())
  })

  it('derives an anonymous status from a persisted anon identity', () => {
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_ANON_USER, JSON.stringify({ user_id: 'u-anon' }))
    const status = readAccountStatus(store)
    expect(status.registered).toBe(true)
    expect(status.type).toBe('anonymous')
    expect(status.userId).toBe('u-anon')
  })

  it('surfaces the OAuth identity + cached profile when present', () => {
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify({ user_id: 'u-oauth', nickname: '张三' }))
    const status = readAccountStatus(store)
    expect(status.type).toBe('oauth')
    expect(status.nickname).toBe('张三')
    expect(status.registered).toBe(true)
  })

  it('does not present a logged_out snapshot as a registered account', () => {
    mocked.getCurrentSessionView.mockReturnValue({ state: 'logged_out' })
    expect(readAccountStatus(new StubStore())).toEqual(emptyStatus())
  })

  it('reports an authenticated SDK session as oauth', () => {
    mocked.getCurrentSessionView.mockReturnValue({ state: 'authenticated', isAnonymous: false, userId: 'u-oauth' })
    const status = readAccountStatus(new StubStore())
    expect(status.registered).toBe(true)
    expect(status.type).toBe('oauth')
    expect(status.userId).toBe('u-oauth')
  })
})

describe('lianxia OAuth callback', () => {
  it('caches the non-secret profile and returns it', async () => {
    mocked.getSessionContext.mockReturnValue(fakeCtx())
    const store = new StubStore()
    const profile = await oauthCallback(ID, 'wechat', 'code-123', 'state-1', store)
    expect(profile.user_id).toBe('u-oauth')
    expect(profile.nickname).toBe('张三')
    expect(JSON.parse(store.getSetting(LIANXIA_SETTING_USER_PROFILE)!)).toMatchObject({
      user_id: 'u-oauth',
      nickname: '张三',
    })
  })

  it('throws when the app is unprovisioned so the UI can surface it', async () => {
    await expect(oauthCallback(null, 'github', 'code', undefined, new StubStore())).rejects.toThrow(
      'not provisioned',
    )
  })

  it('throws when the session did not reach the authenticated state', async () => {
    mocked.getSessionContext.mockReturnValue(
      fakeCtx({ handleCallback: vi.fn(async () => ({ state: 'anonymous' })) }),
    )
    await expect(oauthCallback(ID, 'github', 'code', undefined, new StubStore())).rejects.toThrow(
      'oauth callback left the session',
    )
  })
})

describe('lianxia oauth authorize url', () => {
  it('returns the SDK authorize URL', async () => {
    mocked.getSessionContext.mockReturnValue(fakeCtx())
    expect(await oauthAuthorizeUrl(ID, 'github')).toBe('https://auth.example/authorize')
  })

  it('throws when unprovisioned', async () => {
    await expect(oauthAuthorizeUrl(null, 'github')).rejects.toThrow('not provisioned')
  })
})

describe('lianxia profile refresh', () => {
  it('refreshes the cached profile from the authenticated session', async () => {
    mocked.getSessionContext.mockReturnValue(
      fakeCtx({ getView: vi.fn(() => ({ state: 'authenticated', isAnonymous: false, userId: 'u-oauth' })) }),
    )
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify({})) // stale cache
    const status = await refreshProfile(ID, store)
    expect(status.nickname).toBe('张三')
    expect(status.type).toBe('oauth')
    const cached = JSON.parse(store.getSetting(LIANXIA_SETTING_USER_PROFILE)!)
    expect(cached.nickname).toBe('张三')
  })

  it('returns the cached status when the refresh call fails', async () => {
    mocked.getSessionContext.mockReturnValue(
      fakeCtx({
        getView: vi.fn(() => ({ state: 'authenticated', isAnonymous: false, userId: 'u-oauth' })),
        getCurrentUser: vi.fn(async () => Promise.reject(new Error('profile failed'))),
      }),
    )
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify({ user_id: 'u-oauth', nickname: '旧昵称' }))
    const status = await refreshProfile(ID, store)
    expect(status.nickname).toBe('旧昵称')
    expect(status.userId).toBe('u-oauth')
  })
})

describe('lianxia logout', () => {
  it('clears the cached profile but retains the anonymous identity', async () => {
    const ctx = fakeCtx()
    mocked.getSessionContext.mockReturnValue(ctx)
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_ANON_USER, JSON.stringify({ user_id: 'u-anon' }))
    store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify({ user_id: 'u-oauth', nickname: '张三' }))
    await logout(ID, store)
    expect(ctx.session.logout).toHaveBeenCalledOnce()
    expect(store.getSetting(LIANXIA_SETTING_USER_PROFILE)).toBe('')
    expect(store.getSetting(LIANXIA_SETTING_ANON_USER)).toBe(JSON.stringify({ user_id: 'u-anon' }))
  })

  it('clears locally even when the server logout fails', async () => {
    mocked.getSessionContext.mockReturnValue(
      fakeCtx({ logout: vi.fn(async () => Promise.reject(new Error('offline'))) }),
    )
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify({ user_id: 'u-oauth' }))
    await expect(logout(ID, store)).resolves.toBeUndefined()
    expect(store.getSetting(LIANXIA_SETTING_USER_PROFILE)).toBe('')
  })
})
