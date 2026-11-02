/**
 * lianxia/auth.ts — LianXia user registration + OAuth identity (Phase 2).
 *
 * Implements the Layer-1 pure-client identity flow (see docs/engineering/module/lianxia-integration.md
 * §1, §2): first-launch anonymous registration bound to the device, then optional
 * OAuth (微信/GitHub) upgrade to a formal account. The desktop app NEVER holds
 * app_secret; the active bearer token (anonymous or OAuth) is persistently stored
 * through the secret-aware settings accessor (encrypted at rest) and injected into
 * the client's `Authorization: Bearer` header on authed calls.
 *
 * Offline degradation: anonymous registration (or any OAuth step) failure is never
 * fatal — callers degrade to a not-registered / not-logged-in state so the app
 * remains usable (only license-gated benefits are withheld; that is Phase 3).
 *
 * This module is dependency-injected (store accessor + client) so it is unit-tested
 * without Electron. No secret value is ever written to the logs — only key *names*
 * and booleans.
 */
import { info, warn } from '../../shared/logger'
import type { LianXiaClient, LoginUser } from './client'

/** Non-secret settings: anonymous user identity (user_id only). */
export const LIANXIA_SETTING_ANON_USER = 'lianxia_anonymous_user'
/** Non-secret settings: cached OAuth profile for display (nickname/avatar). */
export const LIANXIA_SETTING_USER_PROFILE = 'lianxia_user_profile'
/**
 * Secret settings key (registered in secretStore.SECRET_KEYS): the active
 * bearer token (access + optional refresh). Holds either the anonymous JWT or
 * the OAuth tokens — stored encrypted at rest, never exposed to the renderer.
 */
export const LIANXIA_SETTING_OAUTH_TOKEN = 'lianxia_oauth_token'

/** Persisted anonymous identity ({ user_id } only — no PII). */
export interface AnonymousUser {
  user_id: string
}

/** Persisted bearer token blob (encrypted at rest in the DB). */
export interface StoredToken {
  access_token: string
  refresh_token?: string
  user_type: 'anonymous' | 'oauth'
}

/** Cached display profile (non-secret). */
export interface UserProfile {
  user_id: string
  nickname?: string
  avatar_url?: string
  email?: string
}

/** Renderer-visible account status (never contains the token). */
export interface AccountStatus {
  registered: boolean
  type: 'anonymous' | 'oauth' | null
  userId: string | null
  nickname: string | null
  avatarUrl: string | null
}

/** Secret-aware settings accessor (BOUND to the app DB in main; a stub in tests). */
export interface AuthStore {
  getSetting(key: string): string | null
  setSetting(key: string, value: string): void
  /** Read a secret key (decrypts via secretStore transparently). */
  getSecret(key: string): string | null
  /** Write a secret key (encrypts via secretStore transparently). */
  setSecret(key: string, value: string): void
}

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** The default not-registered status (before any identity is minted). */
export function emptyStatus(): AccountStatus {
  return { registered: false, type: null, userId: null, nickname: null, avatarUrl: null }
}

/** Best-effort token read; `null` when absent or malformed. */
export function getStoredToken(store: AuthStore): StoredToken | null {
  const t = parseJson<StoredToken>(store.getSecret(LIANXIA_SETTING_OAUTH_TOKEN))
  return t && typeof t.access_token === 'string' && t.access_token ? t : null
}

/** Attach the stored bearer (anonymous or OAuth) to the client for authed calls. */
export function attachStoredToken(client: LianXiaClient, store: AuthStore): void {
  const token = getStoredToken(store)
  client.setUserToken(token ? token.access_token : null)
}

/** Persist a token blob. Replaces any previous anonymous/OAuth token. */
export function saveToken(store: AuthStore, token: StoredToken): void {
  store.setSecret(LIANXIA_SETTING_OAUTH_TOKEN, JSON.stringify(token))
  info('lianxia', '[lianxia] bearer token persisted', {
    user_type: token.user_type,
    has_refresh: !!token.refresh_token,
  })
}

/** Read the persisted anonymous identity. */
export function getAnonUser(store: AuthStore): AnonymousUser | null {
  return parseJson<AnonymousUser>(store.getSetting(LIANXIA_SETTING_ANON_USER))
}

/** Read the cached display profile (may be absent before a successful login). */
export function getCachedProfile(store: AuthStore): UserProfile | null {
  return parseJson<UserProfile>(store.getSetting(LIANXIA_SETTING_USER_PROFILE))
}

/**
 * First-launch anonymous registration. Persists `user_id` (non-secret) and the
 * returned bearer token (secret). Returns `true` on success, `false` on failure
 * (network / not provisioned) so the caller can degrade silently. Never throws.
 * @param client LianXia client (may be `null` when the app is unprovisioned)
 * @param device stable device identity from dispath.ts
 * @param store secret-aware store accessor
 * @param ticket optional PoW/challenge ticket (omitted when difficulty = 0)
 */
export async function registerAnonymousFlow(
  client: LianXiaClient | null,
  device: { device_sn: string; os_type: string },
  store: AuthStore,
  ticket?: string,
): Promise<boolean> {
  // Already registered (anonymous identity present) — do not mint a duplicate.
  if (getAnonUser(store)) return true

  if (!client) {
    warn('lianxia', '[lianxia] anonymous registration skipped: app not provisioned (no app_id)')
    return false
  }
  try {
    const res = await client.registerAnonymous(device, ticket)
    store.setSetting(LIANXIA_SETTING_ANON_USER, JSON.stringify({ user_id: res.user_id }))
    saveToken(store, { access_token: res.token, user_type: 'anonymous' })
    info('lianxia', '[lianxia] anonymous registration succeeded', { user_id: res.user_id })
    return true
  } catch (err: any) {
    warn('lianxia', '[lianxia] anonymous registration failed (offline degrade)', {
      error: err?.message ?? String(err),
    })
    return false
  }
}

/**
 * Read-only account status for the renderer (no network): derives from the
 * persisted anonymous identity, cached profile, and active token type.
 */
export function readAccountStatus(store: AuthStore): AccountStatus {
  const anon = getAnonUser(store)
  const token = getStoredToken(store)
  const profile = getCachedProfile(store)

  if (!anon && !token) return emptyStatus()

  const type = token?.user_type ?? 'anonymous'
  const userId = profile?.user_id ?? anon?.user_id ?? 'unknown'
  return {
    registered: true,
    type,
    userId,
    nickname: profile?.nickname ?? null,
    avatarUrl: profile?.avatar_url ?? null,
  }
}

/**
 * Fetch the provider's authorize URL to open in the system browser.
 * @throws when the client is unavailable (unprovisioned) or the call fails.
 */
export async function oauthAuthorizeUrl(client: LianXiaClient | null, provider: 'github' | 'wechat'): Promise<string> {
  if (!client) throw new Error('lianxia: app not provisioned (no app_id)')
  const url = await client.oauthAuthorizeUrl(provider)
  return url.authorize_url
}

/**
 * Exchange the OAuth callback `code` for tokens + profile, persist both, and
 * return the profile. On success the anonymous token is replaced by the OAuth
 * token (the anonymous identity is kept for potential merge on LianXia side).
 * @throws on callback/network failure (caller surfaces the error to the UI).
 */
export async function oauthCallback(
  client: LianXiaClient | null,
  provider: 'github' | 'wechat',
  code: string,
  state: string | undefined,
  store: AuthStore,
): Promise<UserProfile> {
  if (!client) throw new Error('lianxia: app not provisioned (no app_id)')
  const res = await client.oauthCallback(provider, code, state)
  saveToken(store, {
    access_token: res.access_token,
    refresh_token: res.refresh_token,
    user_type: 'oauth',
  })
  const profile: UserProfile = {
    user_id: res.user.user_id,
    nickname: res.user.nickname,
    avatar_url: res.user.avatar_url,
    email: res.user.email,
  }
  store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify(profile))
  info('lianxia', '[lianxia] oauth login succeeded', { provider, user_id: profile.user_id })
  return profile
}

/**
 * Refresh the cached profile from `/users/me` using the active token. Best-effort:
 * network failures return the cached status rather than throwing. Used by P2-3.
 */
export async function refreshProfile(client: LianXiaClient | null, store: AuthStore): Promise<AccountStatus> {
  const base = readAccountStatus(store)
  if (!client) return base
  const token = getStoredToken(store)
  if (!token) return base
  try {
    attachStoredToken(client, store)
    const user: LoginUser = await client.getCurrentUser()
    store.setSetting(
      LIANXIA_SETTING_USER_PROFILE,
      JSON.stringify({
        user_id: user.user_id,
        nickname: user.nickname,
        avatar_url: user.avatar_url,
        email: user.email,
      }),
    )
    return {
      registered: true,
      type: getStoredToken(store)?.user_type ?? token.user_type,
      userId: user.user_id,
      nickname: user.nickname ?? null,
      avatarUrl: user.avatar_url ?? null,
    }
  } catch (err: any) {
    warn('lianxia', '[lianxia] profile refresh failed (using cached)', {
      error: err?.message ?? String(err),
    })
    return base
  }
}

/**
 * Logout: revoke on LianXia (best-effort) then clear the local token + cached
 * profile. The anonymous identity is intentionally KEPT so a later login can
 * merge/upgrade; only the active session token is removed.
 */
export async function logout(client: LianXiaClient | null, store: AuthStore): Promise<void> {
  if (client && getStoredToken(store)) {
    try {
      attachStoredToken(client, store)
      await client.logout()
    } catch (err: any) {
      warn('lianxia', '[lianxia] server logout failed (proceeding with local clear)', {
        error: err?.message ?? String(err),
      })
    }
  }
  store.setSecret(LIANXIA_SETTING_OAUTH_TOKEN, '')
  store.setSetting(LIANXIA_SETTING_USER_PROFILE, '')
  info('lianxia', '[lianxia] local session cleared (anonymous identity retained)')
}