import { describe, it, expect, beforeEach, vi } from 'vitest'
import { LxError } from '@lianxia/sdk'
import { validateAccountLogin, signInWithPassword } from '../src/main/lianxia/account-login'
import type { LianXiaIdentity } from '../src/main/lianxia/session'

/**
 * TODO-023 — password sign-in for an existing LianXia account.
 *
 * The SDK SessionManager is mocked (the real one is a native koffi core), so
 * these tests exercise only DouXia's validation, payload shape, error wording
 * and log desensitization.
 */
vi.mock('../src/main/lianxia/session', () => ({
  ensureAnonymousSession: vi.fn(),
  getCurrentSessionView: vi.fn(() => null),
  getSessionContext: vi.fn(() => null),
}))

vi.mock('../src/shared/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
}))

import * as session from '../src/main/lianxia/session'
import * as logger from '../src/shared/logger'

const ID: LianXiaIdentity = {
  baseUrl: 'https://fake.example/api/v1',
  appId: 'app-1',
  publicKeyHex: 'a',
  appSlug: 'douxia',
  enabled: true,
}

function fakeCtx(overrides: Record<string, unknown> = {}) {
  return {
    client: {},
    device: {},
    session: {
      login: vi.fn(async () => ({ state: 'authenticated', userId: 'u-full' })),
      ...overrides,
    },
  }
}

const mocked = session as unknown as {
  ensureAnonymousSession: ReturnType<typeof vi.fn>
  getSessionContext: ReturnType<typeof vi.fn>
}

const logged = logger as unknown as {
  info: ReturnType<typeof vi.fn>
  warn: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  vi.clearAllMocks()
  mocked.getSessionContext.mockReturnValue(null)
})

describe('validateAccountLogin', () => {
  it('accepts a valid email and a valid 11-digit phone', () => {
    expect(validateAccountLogin({ contact: 'user@example.com', password: 'pw' })).toBeNull()
    expect(validateAccountLogin({ contact: '13800000000', password: 'pw' })).toBeNull()
  })

  it('rejects a blank contact with field=contact', () => {
    expect(validateAccountLogin({ contact: '   ', password: 'pw' })).toEqual({
      field: 'contact',
      message: '请填写邮箱或手机号。',
    })
  })

  it('rejects a malformed email and a malformed phone with field=contact', () => {
    expect(validateAccountLogin({ contact: 'not-an-email@bad', password: 'pw' })?.field).toBe('contact')
    expect(validateAccountLogin({ contact: '12345', password: 'pw' })?.field).toBe('contact')
  })

  it('rejects an empty password with field=password and has no strength rule', () => {
    expect(validateAccountLogin({ contact: 'user@example.com', password: '' })).toEqual({
      field: 'password',
      message: '请输入密码。',
    })
    // Existing accounts may predate today's strength rule.
    expect(validateAccountLogin({ contact: 'user@example.com', password: '1' })).toBeNull()
  })

  it('never trusts a non-object payload from the renderer', () => {
    expect(validateAccountLogin(null)?.field).toBe('contact')
    expect(validateAccountLogin({ contact: 123, password: 456 })?.field).toBe('contact')
  })
})

describe('signInWithPassword', () => {
  it('passes { email, password, appSlug } for an email contact', async () => {
    const ctx = fakeCtx()
    mocked.getSessionContext.mockReturnValue(ctx)

    const res = await signInWithPassword(ID, { contact: ' user@example.com ', password: 'pw' })

    expect(res).toEqual({ ok: true, message: '登录成功。' })
    expect(mocked.getSessionContext).toHaveBeenCalledWith(ID)
    expect(ctx.session.login).toHaveBeenCalledWith({
      email: 'user@example.com',
      password: 'pw',
      appSlug: 'douxia',
    })
    // The locked correction: login exchanges credentials for a JWT; it must
    // NOT consume or load the anonymous session first.
    expect(mocked.ensureAnonymousSession).not.toHaveBeenCalled()
  })

  it('passes { phone, password, appSlug } for a phone contact', async () => {
    const ctx = fakeCtx()
    mocked.getSessionContext.mockReturnValue(ctx)

    const res = await signInWithPassword(ID, { contact: '13800000000', password: 'pw' })

    expect(res.ok).toBe(true)
    expect(ctx.session.login).toHaveBeenCalledWith({
      phone: '13800000000',
      password: 'pw',
      appSlug: 'douxia',
    })
    expect(mocked.ensureAnonymousSession).not.toHaveBeenCalled()
  })

  it('returns the SAME non-revealing wording for an unknown account and a wrong password', async () => {
    const cases = [
      new LxError('unauthorized', 'unknown account'),
      new LxError('not_found', 'user does not exist'),
      new LxError('forbidden', 'login failed'),
      new LxError('server', 'invalid password for this user'),
    ]
    for (const err of cases) {
      mocked.getSessionContext.mockReturnValue(fakeCtx({ login: vi.fn(async () => Promise.reject(err)) }))
      const res = await signInWithPassword(ID, { contact: 'user@example.com', password: 'pw' })
      expect(res).toEqual({ ok: false, message: '邮箱或手机号或密码错误。' })
      expect(res.message).not.toContain('unknown account')
    }
  })

  it('maps offline failures to the reachable-service wording', async () => {
    const cases = [
      new LxError('network', 'socket closed'),
      new LxError('server', 'Network error: connection refused'),
    ]
    for (const err of cases) {
      mocked.getSessionContext.mockReturnValue(fakeCtx({ login: vi.fn(async () => Promise.reject(err)) }))
      const res = await signInWithPassword(ID, { contact: '13800000000', password: 'pw' })
      expect(res).toEqual({ ok: false, message: '无法连接授权服务，请检查网络后重试。' })
    }
  })

  it('maps rate_limited to the slow-down wording', async () => {
    mocked.getSessionContext.mockReturnValue(
      fakeCtx({ login: vi.fn(async () => Promise.reject(new LxError('rate_limited', '429'))) }),
    )
    const res = await signInWithPassword(ID, { contact: 'user@example.com', password: 'pw' })
    expect(res).toEqual({ ok: false, message: '尝试过于频繁，请稍后再试。' })
  })

  it('falls back to generic wording and never renders raw server text', async () => {
    // A server 500 with no credential wording (and no "login"/"password"
    // token) must not be mistaken for a rejected credential.
    mocked.getSessionContext.mockReturnValue(
      fakeCtx({ login: vi.fn(async () => Promise.reject(new LxError('server', 'kaboom /api/v1/session'))) }),
    )
    const res = await signInWithPassword(ID, { contact: 'user@example.com', password: 'pw' })
    expect(res).toEqual({ ok: false, message: '登录失败，请稍后重试。' })
  })

  it('degrades to the unprovisioned message without touching the SDK', async () => {
    expect(await signInWithPassword(null, { contact: 'user@example.com', password: 'pw' })).toEqual({
      ok: false,
      message: '授权服务未启用，无法登录账号。',
    })
    expect(mocked.getSessionContext).not.toHaveBeenCalled()

    // A non-null identity whose SDK context cannot be built behaves the same.
    expect(await signInWithPassword(ID, { contact: 'user@example.com', password: 'pw' })).toEqual({
      ok: false,
      message: '授权服务未启用，无法登录账号。',
    })
  })

  it('validates locally before constructing any SDK context', async () => {
    const res = await signInWithPassword(ID, { contact: '', password: 'pw' })
    expect(res).toEqual({ ok: false, field: 'contact', message: '请填写邮箱或手机号。' })
    expect(mocked.getSessionContext).not.toHaveBeenCalled()
  })

  it('logs only contactKind + appSlug — never the contact or the password', async () => {
    mocked.getSessionContext.mockReturnValue(fakeCtx())

    await signInWithPassword(ID, { contact: 'user@example.com', password: 'secret-pw' })

    expect(logged.info).toHaveBeenCalledWith(
      'lianxia',
      '[lianxia] password sign-in started',
      { contactKind: 'email', appSlug: 'douxia' },
    )
    expect(logged.info).toHaveBeenCalledWith(
      'lianxia',
      '[lianxia] password sign-in succeeded',
      expect.objectContaining({ state: 'authenticated' }),
    )
    const serialized = JSON.stringify([...logged.info.mock.calls, ...logged.warn.mock.calls])
    expect(serialized).not.toContain('user@example.com')
    expect(serialized).not.toContain('secret-pw')
  })
})
