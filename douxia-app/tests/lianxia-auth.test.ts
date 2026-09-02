import { describe, it, expect } from 'vitest'
import { LianXiaClient } from '../src/main/lianxia/client'
import {
  registerAnonymousFlow,
  readAccountStatus,
  refreshProfile,
  logout,
  oauthCallback,
  emptyStatus,
  LIANXIA_SETTING_ANON_USER,
  LIANXIA_SETTING_OAUTH_TOKEN,
  LIANXIA_SETTING_USER_PROFILE,
} from '../src/main/lianxia/auth'
import type { AuthStore, StoredToken } from '../src/main/lianxia/auth'

/**
 * LianXia Phase 2 — pure-unit coverage for the auth/identity flows
 * (anonymous registration + OAuth login/logout). auth.ts is dependency-injected
 * (store + client), so these run in plain vitest without Electron.
 */

/** Secret-aware in-memory store (mimics the DB-backed settings accessor). */
class StubStore implements AuthStore {
  private map = new Map<string, string>()
  getSetting(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  setSetting(key: string, value: string): void {
    this.map.set(key, value)
  }
  getSecret(key: string): string | null {
    return this.map.get(key) ?? null
  }
  setSecret(key: string, value: string): void {
    this.map.set(key, value)
  }
}

/**
 * Fake client: overrides every network method so no request leaves the test.
 * Runtime flags let specific flows simulate failure (offline/unprovisioned).
 */
class FakeClient extends LianXiaClient {
  failRegister = false
  failOauthCallback = false
  failProfile = false
  token: string | null = null
  constructor() {
    super({ baseUrl: 'https://fake.example/api/v1', appId: 'app-1', publicKeyHex: 'a' })
  }
  setUserToken(token: string | null): void {
    this.token = token
  }
  async registerAnonymous(): Promise<{ user_id: string; token: string }> {
    if (this.failRegister) throw new Error('network down')
    return { user_id: 'u-anon', token: 'ANOON_TOKEN' }
  }
  async oauthAuthorizeUrl(): Promise<{ authorize_url: string }> {
    return { authorize_url: 'https://auth.example/authorize' }
  }
  async oauthCallback(): Promise<{
    access_token: string
    refresh_token: string
    user: { user_id: string; nickname: string }
  }> {
    if (this.failOauthCallback) throw new Error('callback failed')
    return {
      access_token: 'ACC_TOKEN',
      refresh_token: 'REF_TOKEN',
      user: { user_id: 'u-oauth', nickname: '张三' },
    }
  }
  async getCurrentUser(): Promise<{ user_id: string; nickname: string }> {
    if (this.failProfile) throw new Error('profile failed')
    return { user_id: 'u-oauth', nickname: '张三' }
  }
  async logout(): Promise<void> {
    /** no-op server call */
  }
}

describe('lianxia anonymous registration', () => {
  it('degrades to false when the app is not provisioned (no client)', async () => {
    const store = new StubStore()
    expect(await registerAnonymousFlow(null, { device_sn: 'sn', os_type: 'darwin' }, store)).toBe(false)
    expect(store.getSetting(LIANXIA_SETTING_ANON_USER)).toBeNull()
  })

  it('does not mint a duplicate identity when already registered', async () => {
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_ANON_USER, JSON.stringify({ user_id: 'u-anon' }))
    const client = new FakeClient()
    const ok = await registerAnonymousFlow(client, { device_sn: 'sn', os_type: 'darwin' }, store)
    expect(ok).toBe(true)
    expect(store.getSetting(LIANXIA_SETTING_ANON_USER)).toBe(JSON.stringify({ user_id: 'u-anon' }))
  })

  it('persists user_id + bearer token on success', async () => {
    const store = new StubStore()
    const client = new FakeClient()
    const ok = await registerAnonymousFlow(client, { device_sn: 'sn', os_type: 'darwin' }, store)
    expect(ok).toBe(true)
    expect(store.getSetting(LIANXIA_SETTING_ANON_USER)).toBe(JSON.stringify({ user_id: 'u-anon' }))
    const token = JSON.parse(store.getSecret(LIANXIA_SETTING_OAUTH_TOKEN)!) as StoredToken
    expect(token.user_type).toBe('anonymous')
    expect(token.access_token).toBe('ANOON_TOKEN')
  })

  it('degrades to false (offline) on network failure without corrupting state', async () => {
    const store = new StubStore()
    const client = new FakeClient()
    client.failRegister = true
    const ok = await registerAnonymousFlow(client, { device_sn: 'sn', os_type: 'darwin' }, store)
    expect(ok).toBe(false)
    expect(store.getSetting(LIANXIA_SETTING_ANON_USER)).toBeNull()
    expect(store.getSecret(LIANXIA_SETTING_OAUTH_TOKEN)).toBeNull()
  })
})

describe('lianxia account status', () => {
  it('returns the empty status before any identity exists', () => {
    expect(readAccountStatus(new StubStore())).toEqual(emptyStatus())
  })

  it('derives an anonymous trial status from a persisted anon identity', () => {
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_ANON_USER, JSON.stringify({ user_id: 'u-anon' }))
    store.setSecret(
      LIANXIA_SETTING_OAUTH_TOKEN,
      JSON.stringify({ access_token: 't', user_type: 'anonymous' }),
    )
    const status = readAccountStatus(store)
    expect(status.registered).toBe(true)
    expect(status.type).toBe('anonymous')
    expect(status.userId).toBe('u-anon')
  })

  it('surfaces the OAuth identity + cached profile when present', () => {
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify({ user_id: 'u-oauth', nickname: '张三' }))
    store.setSecret(
      LIANXIA_SETTING_OAUTH_TOKEN,
      JSON.stringify({ access_token: 't', user_type: 'oauth' }),
    )
    const status = readAccountStatus(store)
    expect(status.type).toBe('oauth')
    expect(status.nickname).toBe('张三')
    expect(status.registered).toBe(true)
  })
})

describe('lianxia OAuth callback', () => {
  it('persists oauth tokens + profile and returns the profile', async () => {
    const store = new StubStore()
    const client = new FakeClient()
    const profile = await oauthCallback(client, 'wechat', 'code-123', 'state-1', store)
    expect(profile.user_id).toBe('u-oauth')
    expect(profile.nickname).toBe('张三')
    const token = JSON.parse(store.getSecret(LIANXIA_SETTING_OAUTH_TOKEN)!) as StoredToken
    expect(token.user_type).toBe('oauth')
    expect(token.access_token).toBe('ACC_TOKEN')
    expect(token.refresh_token).toBe('REF_TOKEN')
    expect(JSON.parse(store.getSetting(LIANXIA_SETTING_USER_PROFILE)!)).toMatchObject({
      user_id: 'u-oauth',
      nickname: '张三',
    })
  })

  it('throws on a callback failure so the UI can surface it', async () => {
    const store = new StubStore()
    const client = new FakeClient()
    client.failOauthCallback = true
    await expect(oauthCallback(client, 'github', 'code', undefined, store)).rejects.toThrow(
      'callback failed',
    )
    expect(store.getSecret(LIANXIA_SETTING_OAUTH_TOKEN)).toBeNull()
  })
})

describe('lianxia profile refresh', () => {
  it('refreshes the cached profile from /users/me with the stored token', async () => {
    const store = new StubStore()
    store.setSecret(
      LIANXIA_SETTING_OAUTH_TOKEN,
      JSON.stringify({ access_token: 't', user_type: 'oauth' }),
    )
    store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify({})) // stale cache
    const status = await refreshProfile(new FakeClient(), store)
    expect(status.nickname).toBe('张三')
    expect(status.type).toBe('oauth')
    const cached = JSON.parse(store.getSetting(LIANXIA_SETTING_USER_PROFILE)!)
    expect(cached.nickname).toBe('张三')
  })

  it('returns the cached status when the refresh call fails', async () => {
    const store = new StubStore()
    store.setSecret(
      LIANXIA_SETTING_OAUTH_TOKEN,
      JSON.stringify({ access_token: 't', user_type: 'oauth' }),
    )
    store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify({ user_id: 'u-oauth', nickname: '旧昵称' }))
    const client = new FakeClient()
    client.failProfile = true
    const status = await refreshProfile(client, store)
    expect(status.nickname).toBe('旧昵称')
    expect(status.userId).toBe('u-oauth')
  })
})

describe('lianxia logout', () => {
  it('clears the session token + profile but retains the anonymous identity', async () => {
    const store = new StubStore()
    store.setSetting(LIANXIA_SETTING_ANON_USER, JSON.stringify({ user_id: 'u-anon' }))
    store.setSecret(
      LIANXIA_SETTING_OAUTH_TOKEN,
      JSON.stringify({ access_token: 't', user_type: 'oauth' }),
    )
    store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify({ user_id: 'u-oauth', nickname: '张三' }))
    await logout(new FakeClient(), store)
    expect(store.getSecret(LIANXIA_SETTING_OAUTH_TOKEN)).toBe('')
    expect(store.getSetting(LIANXIA_SETTING_USER_PROFILE)).toBe('')
    expect(store.getSetting(LIANXIA_SETTING_ANON_USER)).toBe(JSON.stringify({ user_id: 'u-anon' }))
  })
})