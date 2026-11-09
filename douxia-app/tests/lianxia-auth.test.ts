import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  registerAnonymousFlow,
  readAccountStatus,
  refreshProfile,
  logout,
  oauthCallback,
  oauthAuthorizeUrl,
  upgradeAnonymousAccount,
  validateAccountUpgrade,
  emptyStatus,
  LIANXIA_SETTING_ANON_USER,
  LIANXIA_SETTING_USER_PROFILE,
} from '../src/main/lianxia/auth'
import type { AuthStore } from '../src/main/lianxia/auth'
import type { LianXiaIdentity } from '../src/main/lianxia/session'
import { withSliderChallenge } from '../src/main/lianxia/slider'
import { LxError, SliderRequiredError } from '@lianxia/sdk'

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
  enabled: true,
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
      upgradeAnonymous: vi.fn(async () => ({
        user_id: 'u-full',
        message: 'ok',
        merged: false,
        session: { state: 'authenticated', isAnonymous: false, userId: 'u-full' },
      })),
      upgradeAnonymousWithSlider: vi.fn(async () => ({
        user_id: 'u-full',
        message: 'ok',
        merged: false,
        session: { state: 'authenticated', isAnonymous: false, userId: 'u-full' },
      })),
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

  it('surfaces the cached profile email (TODO-024)', () => {
    const store = new StubStore()
    store.setSetting(
      LIANXIA_SETTING_USER_PROFILE,
      JSON.stringify({ user_id: 'u-oauth', nickname: '张三', email: '12789828@qq.com' }),
    )
    const status = readAccountStatus(store)
    expect(status.type).toBe('oauth')
    expect(status.email).toBe('12789828@qq.com')
  })

  it('returns a null email when the cached profile has none (TODO-024)', () => {
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify({ user_id: 'u-oauth', nickname: '张三' }))
    expect(readAccountStatus(store).email).toBeNull()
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
    expect(status.email).toBe('a@b.c')
    const cached = JSON.parse(store.getSetting(LIANXIA_SETTING_USER_PROFILE)!)
    expect(cached.nickname).toBe('张三')
    expect(cached.email).toBe('a@b.c')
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

describe('lianxia account upgrade — local validation (TODO-020)', () => {
  it('rejects an empty contact (at least one of email/phone)', () => {
    expect(validateAccountUpgrade({ password: 'abcd1234' })).toEqual({
      field: 'contact',
      message: '请填写邮箱或手机号。',
    })
  })

  it('rejects malformed emails and non-Chinese-mobile phone numbers', () => {
    expect(validateAccountUpgrade({ email: 'no-at-sign', password: 'abcd1234' })?.field).toBe('contact')
    expect(validateAccountUpgrade({ email: 'a@b', password: 'abcd1234' })?.field).toBe('contact')
    expect(validateAccountUpgrade({ email: 'a b@c.d', password: 'abcd1234' })?.field).toBe('contact')
    expect(validateAccountUpgrade({ phone: '12345', password: 'abcd1234' })?.field).toBe('contact')
    expect(validateAccountUpgrade({ phone: '12345678901', password: 'abcd1234' })?.field).toBe('contact')
  })

  it('rejects weak passwords (short / letters only / digits only)', () => {
    for (const password of ['a1', 'abcdefgh', '12345678']) {
      expect(validateAccountUpgrade({ email: 'a@b.cd', password })?.field).toBe('password')
    }
  })

  it('accepts email or phone (or both) with a strong password; trims input', () => {
    expect(validateAccountUpgrade({ email: ' a@b.cd ', password: 'abcd1234' })).toBeNull()
    expect(validateAccountUpgrade({ phone: '13800000000', password: 'abcd1234' })).toBeNull()
    expect(validateAccountUpgrade({ email: 'a@b.cd', phone: '13800000000', password: 'abcd1234' })).toBeNull()
  })

  it('treats non-string IPC payloads as validation failures, never crashes', () => {
    expect(validateAccountUpgrade(null)?.field).toBe('contact')
    expect(validateAccountUpgrade({ email: 123, password: 456 })?.field).toBe('contact')
    expect(validateAccountUpgrade({ email: 'a@b.cd', password: 12345678 })?.field).toBe('password')
  })
})

describe('lianxia account upgrade — facade (TODO-020)', () => {
  const GOOD = { email: 'user@example.com', password: 'abcd1234' }

  beforeEach(() => {
    // The upgrade flow must load the SDK session itself (TODO-022); the outer
    // default (null) models a never-loaded manager.
    mocked.ensureAnonymousSession.mockResolvedValue({ state: 'anonymous', userId: 'u-anon' })
  })

  it('degrades to an outcome (no throw) when the app is unprovisioned', async () => {
    const res = await upgradeAnonymousAccount(null, GOOD)
    expect(res.ok).toBe(false)
    expect(res.message).toContain('未启用')
  })

  it('returns validation outcomes without any SDK call', async () => {
    const res = await upgradeAnonymousAccount(ID, { password: 'abcd1234' })
    expect(res.ok).toBe(false)
    expect(res.field).toBe('contact')
    expect(mocked.getSessionContext).not.toHaveBeenCalled()
  })

  it('sends only the supplied contact fields (trimmed) and reports the in-place success', async () => {
    const ctx = fakeCtx()
    mocked.getSessionContext.mockReturnValue(ctx)
    const res = await upgradeAnonymousAccount(ID, { email: ' user@example.com ', password: 'abcd1234' })
    expect(res.ok).toBe(true)
    expect(ctx.session.upgradeAnonymous).toHaveBeenCalledWith({
      email: 'user@example.com',
      password: 'abcd1234',
    })
    expect(ctx.session.upgradeAnonymousWithSlider).not.toHaveBeenCalled()
  })

  it('after a merge, signs in inline with the SAME typed credentials (§5) and reports ok:true + merged:true', async () => {
    const ctx = fakeCtx({
      upgradeAnonymous: vi.fn(async () => ({
        user_id: 'u-existing',
        message: 'merged',
        merged: true,
        session: { state: 'logged_out' },
      })),
      login: vi.fn(async () => ({ state: 'authenticated', isAnonymous: false, userId: 'u-existing' })),
    })
    mocked.getSessionContext.mockReturnValue(ctx)
    const res = await upgradeAnonymousAccount(ID, GOOD)
    expect(ctx.session.login).toHaveBeenCalledWith({ email: 'user@example.com', password: 'abcd1234', appSlug: 'douxia' })
    expect(res.ok).toBe(true)
    expect(res.merged).toBe(true)
    expect(res.message).toContain('自动登录')
  })

  it('after a merge with phone-only credentials, the inline login reuses the phone', async () => {
    const ctx = fakeCtx({
      upgradeAnonymous: vi.fn(async () => ({
        user_id: 'u-existing',
        message: 'merged',
        merged: true,
        session: { state: 'logged_out' },
      })),
      login: vi.fn(async () => ({ state: 'authenticated', isAnonymous: false, userId: 'u-existing' })),
    })
    mocked.getSessionContext.mockReturnValue(ctx)
    const res = await upgradeAnonymousAccount(ID, { phone: '13800000000', password: 'abcd1234' })
    expect(ctx.session.login).toHaveBeenCalledWith({ phone: '13800000000', password: 'abcd1234', appSlug: 'douxia' })
    expect(res.ok).toBe(true)
    expect(res.merged).toBe(true)
  })

  it('falls back to ok:false + merged:true (sign in with that account) when the inline login fails', async () => {
    // One in-memory retry, then hand over to the sign-in form. (Current
    // servers verify the password before merging, so this is reachable via
    // transient login failures; older servers could land here with a
    // mismatched password.)
    const ctx = fakeCtx({
      upgradeAnonymous: vi.fn(async () => ({
        user_id: 'u-existing',
        message: 'merged',
        merged: true,
        session: { state: 'logged_out' },
      })),
      login: vi.fn(async () => {
        throw new Error('网络超时')
      }),
    })
    mocked.getSessionContext.mockReturnValue(ctx)
    const res = await upgradeAnonymousAccount(ID, GOOD)
    expect(ctx.session.login).toHaveBeenCalledTimes(1)
    expect(ctx.session.login).toHaveBeenCalledWith(
      expect.objectContaining({ appSlug: 'douxia' }),
    )
    expect(res.ok).toBe(false)
    expect(res.merged).toBe(true)
    expect(res.message).toContain('登录')
    // The typed password must never be echoed back through the outcome.
    expect(res.message).not.toContain('abcd1234')
  })

  it('continues the same attempt through the slider path when a solution is given', async () => {
    const ctx = fakeCtx()
    mocked.getSessionContext.mockReturnValue(ctx)
    const solution = { track: [{ t: 0, x: 0, y: 0 }] }
    const res = await upgradeAnonymousAccount(ID, GOOD, solution as never)
    expect(res.ok).toBe(true)
    expect(ctx.session.upgradeAnonymousWithSlider).toHaveBeenCalledTimes(1)
    expect(ctx.session.upgradeAnonymous).not.toHaveBeenCalled()
  })

  it('RETHROWS a slider escalation so runWithSlider keeps driving the attempt', async () => {
    const slider = Object.assign(new Error('slider challenge required'), { name: 'SliderRequiredError' })
    mocked.getSessionContext.mockReturnValue(fakeCtx({ upgradeAnonymous: vi.fn(async () => Promise.reject(slider)) }))
    await expect(upgradeAnonymousAccount(ID, GOOD)).rejects.toBe(slider)
  })

  it('maps SDK rejections to end-user wording (never the raw server text)', async () => {
    mocked.getSessionContext.mockReturnValue(
      fakeCtx({
        upgradeAnonymous: vi.fn(async () =>
          Promise.reject(new LxError('server', 'invalid email format provided')),
        ),
      }),
    )
    const res = await upgradeAnonymousAccount(ID, GOOD)
    expect(res.ok).toBe(false)
    expect(res.field).toBe('contact')
    expect(res.message).toBe('请输入有效的邮箱地址。')
  })

  it('maps an offline transport failure to the reachable-service wording', async () => {
    mocked.getSessionContext.mockReturnValue(
      fakeCtx({
        upgradeAnonymous: vi.fn(async () =>
          Promise.reject(new LxError('server', 'Network error: connection refused')),
        ),
      }),
    )
    const res = await upgradeAnonymousAccount(ID, GOOD)
    expect(res.ok).toBe(false)
    expect(res.message).toContain('无法连接授权服务')
  })

  it('treats a contact collision error from the server as already-signed-in wording', async () => {
    mocked.getSessionContext.mockReturnValue(
      fakeCtx({
        upgradeAnonymous: vi.fn(async () =>
          Promise.reject(new LxError('server', 'account is already a full account')),
        ),
      }),
    )
    const res = await upgradeAnonymousAccount(ID, GOOD)
    expect(res.message).toBe('当前已是正式账号，无需升级。')
  })

  it('degrades any non-LxError throw to the generic wording', async () => {
    mocked.getSessionContext.mockReturnValue(
      fakeCtx({ upgradeAnonymous: vi.fn(async () => Promise.reject(new Error('kaboom'))) }),
    )
    const res = await upgradeAnonymousAccount(ID, GOOD)
    expect(res.ok).toBe(false)
    expect(res.message).toBe('账户升级失败，请稍后重试。')
  })

  // TODO-022: getSessionContext only constructs the SDK managers; the session
  // is loaded by ensureAnonymousSession. Without that call the SDK rejects the
  // upgrade with "No session to upgrade", which is exactly what this fake does.
  it('loads the anonymous session BEFORE upgradeAnonymous (TODO-022 regression)', async () => {
    let sessionLoaded = false
    mocked.ensureAnonymousSession.mockImplementation(async () => {
      sessionLoaded = true
      return { state: 'anonymous', userId: 'u-anon' }
    })
    const ctx = fakeCtx({
      upgradeAnonymous: vi.fn(async () => {
        if (!sessionLoaded) throw new LxError('server', 'Verification error: No session to upgrade.')
        return {
          user_id: 'u-full',
          message: 'ok',
          merged: false,
          session: { state: 'authenticated', isAnonymous: false, userId: 'u-full' },
        }
      }),
    })
    mocked.getSessionContext.mockReturnValue(ctx)

    const res = await upgradeAnonymousAccount(ID, GOOD)

    expect(res.ok).toBe(true)
    expect(mocked.ensureAnonymousSession).toHaveBeenCalledWith(ID, undefined)
    expect(ctx.session.upgradeAnonymous).toHaveBeenCalledTimes(1)
  })

  it('forwards the solved slider to the session load and keeps the slider upgrade variant', async () => {
    const ctx = fakeCtx()
    mocked.getSessionContext.mockReturnValue(ctx)
    const solution = { track: [{ t: 0, x: 0, y: 0 }] }

    const res = await upgradeAnonymousAccount(ID, GOOD, solution as never)

    expect(mocked.ensureAnonymousSession).toHaveBeenCalledWith(ID, solution)
    expect(ctx.session.upgradeAnonymousWithSlider).toHaveBeenCalledTimes(1)
    expect(ctx.session.upgradeAnonymous).not.toHaveBeenCalled()
    expect(res.ok).toBe(true)
  })

  it('RETHROWS a real slider escalation raised while loading the anonymous session', async () => {
    const slider = new SliderRequiredError({ token: 'tk-1' } as never)
    mocked.ensureAnonymousSession.mockRejectedValue(slider)
    const ctx = fakeCtx()
    mocked.getSessionContext.mockReturnValue(ctx)

    await expect(upgradeAnonymousAccount(ID, GOOD)).rejects.toBe(slider)
    expect(ctx.session.upgradeAnonymous).not.toHaveBeenCalled()
  })

  it('runWithSlider retries the SAME attempt when the session load escalates to a slider', async () => {
    const challenge = { token: 'tk-1', image_width: 300 } as never
    const solution = { token: 'tk-1', track: [{ t: 0, x: 0, y: 0 }] } as never
    const ctx = fakeCtx()
    mocked.getSessionContext.mockReturnValue(ctx)
    let attempt = 0
    mocked.ensureAnonymousSession.mockImplementation(async () => {
      attempt += 1
      if (attempt === 1) throw new SliderRequiredError(challenge)
      return { state: 'anonymous', userId: 'u-anon' }
    })
    const request = vi.fn(async () => solution)

    const res = await withSliderChallenge((s) => upgradeAnonymousAccount(ID, GOOD, s), request as never)

    expect(request).toHaveBeenCalledTimes(1)
    expect(mocked.ensureAnonymousSession).toHaveBeenCalledTimes(2)
    expect(mocked.ensureAnonymousSession).toHaveBeenNthCalledWith(2, ID, solution)
    expect(ctx.session.upgradeAnonymousWithSlider).toHaveBeenCalledTimes(1)
    expect(ctx.session.upgradeAnonymous).not.toHaveBeenCalled()
    expect(res.ok).toBe(true)
  })

  it('returns the unprovisioned outcome without an SDK upgrade call when no session loads', async () => {
    const ctx = fakeCtx()
    mocked.getSessionContext.mockReturnValue(ctx)

    for (const view of [null, { state: 'logged_out' }]) {
      mocked.ensureAnonymousSession.mockResolvedValue(view)
      const res = await upgradeAnonymousAccount(ID, GOOD)
      expect(res).toEqual({ ok: false, message: '授权服务未启用，无法升级账号。' })
    }

    expect(ctx.session.upgradeAnonymous).not.toHaveBeenCalled()
    expect(ctx.session.upgradeAnonymousWithSlider).not.toHaveBeenCalled()
  })
})
