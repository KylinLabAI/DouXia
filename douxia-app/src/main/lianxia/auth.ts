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
import { LxError, SliderRequiredError } from '@lianxia/sdk'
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
  /** Cached profile email (display only; never a token). */
  email: string | null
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
  return {
    registered: false,
    type: null,
    userId: null,
    nickname: null,
    avatarUrl: null,
    email: null,
  }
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
    email: profile?.email ?? null,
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
      email: profile.email ?? null,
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

// ─── Anonymous → full-account upgrade (TODO-020) ─────────────────────
//
// The upgrade is **in place**: the server completes the anonymous row, so the
// device binding, the trial chain and the license stay attached to the same
// identity, and the SDK re-signs in with the supplied credentials. Two
// outcomes are not errors and must stay distinguishable:
//   - in place → `merged: false`, the session turns authenticated & non-anonymous;
//   - the contact already belongs to an account → the server MERGES the
//     anonymous identity into it and clears the local session (`merged: true`).
//     The typed credentials are reused ONCE, in memory, to sign straight into
//     that account (§5 inline auto-login): success reports `ok: true` +
//     `merged: true`; when the typed password is not the existing account's,
//     the outcome falls back to `ok: false` and the renderer hands the user to
//     the sign-in form.
//
// Field rules mirror the server (`common::utils`): at least one of an email
// or a Chinese mobile number — both may be supplied — and a password of at
// least 8 characters with letters and digits. Messages are end-user wording:
// the server's own text is never shown raw.

/** Which part of the upgrade form the user can fix for a validation failure. */
export type AccountUpgradeField = 'contact' | 'password'

/** Upgrade form input (arrives from IPC in any shape — validated below). */
export interface AccountUpgradeInput {
  email?: string
  phone?: string
  password: string
  displayName?: string
}

/** Form-renderable outcome — `ok` / `merged` / `field` + end-user wording. */
export interface AccountUpgradeOutcome {
  ok: boolean
  /**
   * The contact already had an account; the anonymous one was merged into it.
   * `ok: true` means the inline auto-login with the typed credentials
   * succeeded; `ok: false` means the user must sign in with that account.
   */
  merged?: boolean
  /** Set when the user can correct the input and retry without losing it. */
  field?: AccountUpgradeField
  message: string
}

/** Same shape the server accepts (`common::utils::validate_email`). */
export function isValidEmail(email: string): boolean {
  const at = email.indexOf('@')
  if (at <= 0 || at !== email.lastIndexOf('@')) return false
  const local = email.slice(0, at)
  const domain = email.slice(at + 1)
  return (
    local.length <= 64 &&
    email.length <= 255 &&
    domain.length > 2 &&
    domain.includes('.') &&
    !/\s/.test(email)
  )
}

/** Same shape the server accepts: a Chinese mobile number. */
export function isValidPhone(phone: string): boolean {
  return /^1[3-9]\d{9}$/.test(phone)
}

/**
 * Validate the form before any network call. Returns `null` when the input is
 * acceptable; otherwise the field to highlight plus end-user wording.
 * `input` is deliberately `unknown`: the IPC boundary hands renderer data
 * straight here, so the shape is checked in the same place as the rules.
 */
export function validateAccountUpgrade(
  input: unknown,
): { field: AccountUpgradeField; message: string } | null {
  const v = (input ?? {}) as Partial<AccountUpgradeInput>
  const email = typeof v.email === 'string' ? v.email.trim() : ''
  const phone = typeof v.phone === 'string' ? v.phone.trim() : ''
  const password = typeof v.password === 'string' ? v.password : ''

  if (!email && !phone) return { field: 'contact', message: '请填写邮箱或手机号。' }
  if (email && (email.length > 255 || !isValidEmail(email))) {
    return { field: 'contact', message: '请输入有效的邮箱地址。' }
  }
  if (phone && !isValidPhone(phone)) return { field: 'contact', message: '请输入有效的 11 位手机号。' }
  if (password.length < 8 || !/[A-Za-z]/.test(password) || !/\d/.test(password)) {
    return { field: 'password', message: '密码至少 8 位，需包含字母和数字。' }
  }
  return null
}

/**
 * Map an SDK failure onto end-user wording. The server's text is server-owned
 * (and partly technical): only the recognised causes are surfaced in a
 * translated form, everything else gets one generic message.
 */
function isOfflineFailure(e: unknown): boolean {
  if (!(e instanceof LxError)) return false
  if (e.code === 'network') return true
  // The live wire shape for transport failures is `code: 'server'` plus a
  // "Network error: …" message (the FFI mapper cannot emit `network`).
  return e.code === 'server' && /network|timeout|connection|refused|dns|unreachable/i.test(e.message)
}

function outcomeFromError(e: unknown): AccountUpgradeOutcome {
  if (!(e instanceof LxError)) return { ok: false, message: '账户升级失败，请稍后重试。' }
  const message = e.message
  if (/already a full account|only anonymous accounts can be upgraded/i.test(message)) {
    return { ok: false, message: '当前已是正式账号，无需升级。' }
  }
  if (/invalid email format/i.test(message)) {
    return { ok: false, field: 'contact', message: '请输入有效的邮箱地址。' }
  }
  if (/invalid phone format/i.test(message)) {
    return { ok: false, field: 'contact', message: '请输入有效的 11 位手机号。' }
  }
  if (/password must be at least/i.test(message)) {
    return { ok: false, field: 'password', message: '密码至少 8 位，需包含字母和数字。' }
  }
  if (/email or phone is required/i.test(message)) {
    return { ok: false, field: 'contact', message: '请填写邮箱或手机号。' }
  }
  if (/no session to upgrade/i.test(message)) {
    return { ok: false, message: '当前会话已失效，请重启豆匣后重试。' }
  }
  if (isOfflineFailure(e)) {
    return { ok: false, message: '无法连接恋匣服务，请检查网络后重试。' }
  }
  if (e.code === 'unauthorized') {
    return { ok: false, message: '登录状态已过期，请重启豆匣后重试。' }
  }
  return { ok: false, message: '账户升级失败，请稍后重试。' }
}

/**
 * Upgrade this install's anonymous identity to a full account.
 *
 * Local validation runs before any network call. A slider escalation is
 * RETHROWN — not outcome-ified — so the caller (`runWithSlider`) keeps
 * driving the SAME attempt and retries it with the solved challenge, exactly
 * like `registerAnonymousFlow`. Every other failure becomes an outcome the
 * form can render, so the user keeps what they typed.
 */
export async function upgradeAnonymousAccount(
  identity: LianXiaIdentity | null,
  input: unknown,
  sliderSolution?: SliderSolution,
): Promise<AccountUpgradeOutcome> {
  const invalid = validateAccountUpgrade(input)
  if (invalid) return { ok: false, ...invalid }

  const raw = (input ?? {}) as Partial<AccountUpgradeInput>
  const ctx = identity ? getSessionContext(identity) : null
  if (!ctx || !identity) {
    warn('lianxia', '[lianxia] account upgrade skipped: app not provisioned (no app_id)')
    return { ok: false, message: '恋匣服务未启用，无法升级账号。' }
  }
  // `getSessionContext` only constructs the SDK managers; the current session
  // is loaded by `ensureAnonymousSession`. Without it the SDK rejects
  // `upgradeAnonymous` with "No session to upgrade". Keep this outside the try
  // below so a SliderRequiredError propagates to runWithSlider like the
  // upgrade's own slider escalation.
  const view = await ensureAnonymousSession(identity, sliderSolution)
  if (!view || !view.userId) {
    warn('lianxia', '[lianxia] account upgrade skipped: anonymous session unavailable')
    return { ok: false, message: '恋匣服务未启用，无法升级账号。' }
  }
  // The payload comes from the renderer, so a non-string field must not reach
  // an SDK call (or `.trim()`) — re-check the types here as well.
  const email = typeof raw.email === 'string' ? raw.email.trim() : ''
  const phone = typeof raw.phone === 'string' ? raw.phone.trim() : ''
  const displayName = typeof raw.displayName === 'string' ? raw.displayName.trim() : ''
  const password = typeof raw.password === 'string' ? raw.password : ''
  try {
    info('lianxia', '[lianxia] account upgrade started', { has_email: !!email, has_phone: !!phone })
    const result = await (sliderSolution
      ? ctx.session.upgradeAnonymousWithSlider(
          {
            ...(email ? { email } : {}),
            ...(phone ? { phone } : {}),
            password,
            ...(displayName ? { displayName } : {}),
          },
          sliderSolution,
        )
      : ctx.session.upgradeAnonymous({
          ...(email ? { email } : {}),
          ...(phone ? { phone } : {}),
          password,
          ...(displayName ? { displayName } : {}),
        }))
    if (result.merged) {
      info('lianxia', '[lianxia] anonymous account merged into an existing account', {
        user_id: result.user_id,
      })
      // Inline auto-login (§5): the merge cleared the local session, but the
      // user JUST typed credentials for this contact — reuse them once, in
      // memory only, so the merge feels like a single upgrade step. (Current
      // servers verify that password against the target account BEFORE
      // merging, so the login normally succeeds; older generations merge by
      // contact ownership alone and can land here with a mismatched password.)
      // Any failure falls back to the classic "sign in with that account"
      // wording. The password is never persisted, echoed or logged.
      try {
        const signedIn = await ctx.session.login({
          ...(email ? { email } : {}),
          ...(phone ? { phone } : {}),
          password,
          appSlug: identity.appSlug,
        })
        info('lianxia', '[lianxia] inline auto-login after merge succeeded', {
          user_id: signedIn.userId,
        })
        return {
          ok: true,
          merged: true,
          message: '该联系方式已绑定正式账号，匿名试用已并入其中；已自动登录原账号。',
        }
      } catch (loginErr: unknown) {
        warn('lianxia', '[lianxia] inline auto-login after merge failed — asking the user to sign in', {
          error: loginErr instanceof Error ? loginErr.message : String(loginErr),
        })
      }
      return {
        ok: false,
        merged: true,
        message: '该邮箱或手机号已绑定正式账号，匿名试用已并入其中；请使用原有账号登录。',
      }
    }
    info('lianxia', '[lianxia] account upgraded in place', { user_id: result.user_id })
    return { ok: true, message: '升级成功；试用记录与设备绑定不受影响。' }
  } catch (err: unknown) {
    // The slider escalation is not a failure of the flow: the caller keeps
    // driving the same attempt (Phase E), so this specific error propagates.
    if (err instanceof SliderRequiredError || (err instanceof Error && err.name === 'SliderRequiredError')) {
      throw err
    }
    warn('lianxia', '[lianxia] account upgrade failed', {
      error: err instanceof Error ? err.message : String(err),
    })
    return outcomeFromError(err)
  }
}
