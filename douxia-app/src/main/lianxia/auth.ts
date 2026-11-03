/**
 * lianxia/auth.ts — SDK-backed account identity facade for DouXia.
 *
 * The hand-rolled OAuth/REST flow is gone: the SDK core owns token storage
 * (OS keychain / core persistence), anonymous registration, OAuth exchange and
 * logout. This module only maps the SDK `SessionManager` into DouXia's
 * renderer-safe `AccountStatus` / `UserProfile` shapes and caches the
 * **non-secret** display data (user id, nickname, avatar).
 *
 * Offline degradation: every network step is best-effort — failures return the
 * not-registered / cached state instead of throwing (the app stays usable; only
 * license-gated benefits are withheld).
 *
 * No token ever reaches DouXia's settings or secrets store: the bearer lives in
 * the SDK core.
 */
import type { OAuthProvider, SessionView, SliderSolution } from '@lianxia/sdk'
import { info, warn } from '../../shared/logger'
import { ensureAnonymousSession, getCurrentSessionView, getSessionContext } from './session'
import type { LianXiaIdentity } from './session'

/** Non-secret settings: anonymous user identity (user_id only). */
export const LIANXIA_SETTING_ANON_USER = 'lianxia_anonymous_user'
/** Non-secret settings: cached OAuth profile for display (nickname/avatar). */
export const LIANXIA_SETTING_USER_PROFILE = 'lianxia_user_profile'

/** Persisted anonymous identity ({ user_id } only — no PII). */
export interface AnonymousUser {
  user_id: string
}

/** Cached display profile (non-secret). */
export interface UserProfile {
  user_id: string
  nickname?: string
  avatar_url?: string
  email?: string
}

/** Renderer-visible account status (never contains a token). */
export interface AccountStatus {
  registered: boolean
  type: 'anonymous' | 'oauth' | null
  userId: string | null
  nickname: string | null
  avatarUrl: string | null
}

/** Settings accessor (BOUND to the app DB in main; a stub in tests). */
export interface AuthStore {
  getSetting(key: string): string | null
  setSetting(key: string, value: string): void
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

/** Read the persisted anonymous identity. */
export function getAnonUser(store: AuthStore): AnonymousUser | null {
  return parseJson<AnonymousUser>(store.getSetting(LIANXIA_SETTING_ANON_USER))
}

/** Read the cached display profile (may be absent before a successful login). */
export function getCachedProfile(store: AuthStore): UserProfile | null {
  return parseJson<UserProfile>(store.getSetting(LIANXIA_SETTING_USER_PROFILE))
}

function cacheProfile(store: AuthStore, profile: UserProfile): void {
  store.setSetting(LIANXIA_SETTING_USER_PROFILE, JSON.stringify(profile))
}

/** Map the SDK user record into DouXia's display profile. */
function toUserProfile(user: {
  id?: string | null
  display_name?: string | null
  avatar_url?: string | null
  email?: string | null
}): UserProfile {
  return {
    user_id: user.id ?? 'unknown',
    nickname: user.display_name ?? undefined,
    avatar_url: user.avatar_url ?? undefined,
    email: user.email ?? undefined,
  }
}

function accountType(
  view: SessionView | null,
  profile: UserProfile | null,
  anon: AnonymousUser | null,
): AccountStatus['type'] {
  if (view?.state === 'authenticated' && !view.isAnonymous) return 'oauth'
  if (profile) return 'oauth'
  if (view?.state === 'anonymous' || anon) return 'anonymous'
  return null
}

/**
 * Read-only account status for the renderer (no network): derives from the
 * SDK session snapshot plus the persisted non-secret caches.
 */
export function readAccountStatus(store: AuthStore): AccountStatus {
  const anon = getAnonUser(store)
  const profile = getCachedProfile(store)
  const view = getCurrentSessionView()

  // A `logged_out` snapshot carries no identity — it must not present as a
  // registered account with a placeholder id.
  if (!anon && !profile && (!view || view.state === 'logged_out')) return emptyStatus()

  const type = accountType(view, profile, anon)
  const userId = profile?.user_id ?? view?.userId ?? anon?.user_id ?? null
  return {
    registered: true,
    type,
    userId,
    nickname: profile?.nickname ?? null,
    avatarUrl: profile?.avatar_url ?? null,
  }
}

/**
 * First-launch anonymous registration (SDK `ensureAnonymousSession`). Persists
 * the non-secret `user_id`; the bearer lives in the SDK core. Returns `false`
 * when unprovisioned / offline so the caller can degrade silently.
 * @throws SliderRequiredError when the server escalates to a slider CAPTCHA
 *         (the caller solves it and retries with `sliderSolution`, Phase E).
 * @param identity resolved LianXia config (may be `null` when unprovisioned)
 * @param store settings accessor (non-secret cache)
 * @param sliderSolution optional solved slider challenge
 */
export async function registerAnonymousFlow(
  identity: LianXiaIdentity | null,
  store: AuthStore,
  sliderSolution?: SliderSolution,
): Promise<boolean> {
  if (!identity) {
    const cached = getAnonUser(store)
    if (!cached) warn('lianxia', '[lianxia] anonymous registration skipped: app not provisioned (no app_id)')
    return !!cached
  }
  // `ensureAnonymousSession` is idempotent in the core: a restored, still-valid
  // anonymous session is reused, so this never mints a duplicate identity.
  const view = await ensureAnonymousSession(identity, sliderSolution)
  if (!view || !view.userId) {
    warn('lianxia', '[lianxia] anonymous registration failed (offline degrade)')
    return false
  }
  store.setSetting(LIANXIA_SETTING_ANON_USER, JSON.stringify({ user_id: view.userId }))
  info('lianxia', '[lianxia] anonymous registration succeeded', { user_id: view.userId })
  return true
}

/**
 * Fetch the provider's authorize URL to open in the system browser.
 * @throws when the app is unprovisioned or the SDK call fails.
 */
export async function oauthAuthorizeUrl(
  identity: LianXiaIdentity | null,
  provider: OAuthProvider,
): Promise<string> {
  const ctx = identity ? getSessionContext(identity) : null
  if (!ctx) throw new Error('lianxia: app not provisioned (no app_id)')
  return ctx.session.oauthAuthorizeUrl(provider)
}

/**
 * Complete the OAuth flow with the callback params, persist the non-secret
 * profile cache, and return the profile. The SDK core replaces the anonymous
 * session with the authenticated one (and keeps the anonymous identity for a
 * possible server-side merge).
 * @throws on callback/network failure (caller surfaces the error to the UI).
 */
export async function oauthCallback(
  identity: LianXiaIdentity | null,
  provider: OAuthProvider,
  code: string,
  state: string | undefined,
  store: AuthStore,
): Promise<UserProfile> {
  const ctx = identity ? getSessionContext(identity) : null
  if (!ctx) throw new Error('lianxia: app not provisioned (no app_id)')
  const view = await ctx.session.handleCallback(provider, code, state)
  if (view.state !== 'authenticated') {
    throw new Error(`lianxia: oauth callback left the session in "${view.state}"`)
  }
  const user = await ctx.session.getCurrentUser()
  const profile = toUserProfile(user)
  cacheProfile(store, profile)
  info('lianxia', '[lianxia] oauth login succeeded', { provider, user_id: profile.user_id })
  return profile
}

/**
 * Refresh the cached profile from the SDK session (best-effort). Network
 * failures return the cached status rather than throwing.
 */
export async function refreshProfile(
  identity: LianXiaIdentity | null,
  store: AuthStore,
): Promise<AccountStatus> {
  const base = readAccountStatus(store)
  const ctx = identity ? getSessionContext(identity) : null
  if (!ctx) return base
  const view = ctx.session.getView()
  if (view.state !== 'authenticated') return base
  try {
    const user = await ctx.session.getCurrentUser()
    const profile = toUserProfile(user)
    cacheProfile(store, profile)
    return {
      registered: true,
      type: 'oauth',
      userId: profile.user_id,
      nickname: profile.nickname ?? null,
      avatarUrl: profile.avatar_url ?? null,
    }
  } catch (err: unknown) {
    warn('lianxia', '[lianxia] profile refresh failed (using cached)', {
      error: err instanceof Error ? err.message : String(err),
    })
    return base
  }
}

/**
 * Logout: revoke on LianXia via the SDK core (best-effort) and clear the cached
 * display profile. The anonymous identity cache is intentionally KEPT so a later
 * login can merge/upgrade; only the active session is dropped.
 */
export async function logout(identity: LianXiaIdentity | null, store: AuthStore): Promise<void> {
  const ctx = identity ? getSessionContext(identity) : null
  if (ctx && ctx.session.getView().state !== 'logged_out') {
    try {
      await ctx.session.logout()
    } catch (err: unknown) {
      warn('lianxia', '[lianxia] server logout failed (proceeding with local clear)', {
        error: err instanceof Error ? err.message : String(err),
      })
    }
  }
  store.setSetting(LIANXIA_SETTING_USER_PROFILE, '')
  info('lianxia', '[lianxia] local session cleared (anonymous identity retained)')
}
