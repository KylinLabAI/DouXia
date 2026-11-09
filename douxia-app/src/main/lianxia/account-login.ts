/**
 * lianxia/account-login.ts — password sign-in for an existing LianXia account
 * (TODO-023).
 *
 * The 升级账号 block used to offer only "创建新账号升级" (`upgradeAnonymous`).
 * A user who already owns an account had no in-form way back: a contact
 * collision merged the anonymous row and told them to sign in elsewhere. This
 * module owns that second mode's form rules, outcome shape and end-user
 * wording, mirroring the split used by the upgrade facade in `auth.ts`.
 *
 * `login` exchanges credentials for a JWT; unlike `upgradeAnonymous` it does
 * NOT consume the current anonymous session. So there is deliberately no
 * `ensureAnonymousSession` call and no slider escalation here — the SDK has no
 * slider variant of `login`.
 *
 * The credential failure wording is deliberately non-revealing: a wrong
 * password and an unknown account produce the SAME message, so the form cannot
 * be used to probe which contacts are registered. Logs carry only the contact
 * *kind* and `appSlug`, never the contact, the password or raw server text.
 */
import { LxError } from '@lianxia/sdk'
import { info, warn } from '../../shared/logger'
import { isValidEmail, isValidPhone } from './auth'
import { getSessionContext } from './session'
import type { LianXiaIdentity } from './session'

/** Email address or Chinese mobile number — whichever the account uses. */
export interface AccountLoginInput {
  contact: string
  password: string
}

/** Which part of the form the user can fix for a local validation failure. */
export type AccountLoginField = 'contact' | 'password'

/** Form-renderable outcome — `ok` / `field` + end-user wording. */
export interface AccountLoginOutcome {
  ok: boolean
  field?: AccountLoginField
  message: string
}

const CREDENTIALS_REJECTED = '邮箱或手机号或密码错误。'

/**
 * Validate the form before any network call. Returns `null` when the input is
 * acceptable; otherwise the field to highlight plus end-user wording.
 *
 * `input` is deliberately `unknown`: the IPC boundary hands renderer data
 * straight here, so the shape is checked in the same place as the rules. The
 * password is only required, not strength-checked — an existing account may
 * predate today's rule and the server stays the authority.
 */
export function validateAccountLogin(
  input: unknown,
): { field: AccountLoginField; message: string } | null {
  const v = (input ?? {}) as Partial<AccountLoginInput>
  const contact = typeof v.contact === 'string' ? v.contact.trim() : ''
  const password = typeof v.password === 'string' ? v.password : ''

  if (!contact) return { field: 'contact', message: '请填写邮箱或手机号。' }
  if (contact.includes('@')) {
    if (!isValidEmail(contact)) return { field: 'contact', message: '请输入有效的邮箱地址。' }
  } else if (!isValidPhone(contact)) {
    return { field: 'contact', message: '请输入有效的 11 位手机号。' }
  }
  if (!password) return { field: 'password', message: '请输入密码。' }
  return null
}

/** Local copy of the transport-failure rule in `auth.ts` (private there). */
function isOfflineFailure(e: LxError): boolean {
  if (e.code === 'network') return true
  // The live wire shape is `code: 'server'` plus a "Network error: …" message.
  return e.code === 'server' && /network|timeout|connection|refused|dns|unreachable/i.test(e.message)
}

/**
 * Map an SDK failure onto end-user wording. The server's text is server-owned
 * (and may carry a request URL or a one-time code), so it is NEVER rendered.
 * The credential family is matched both by code and by recognisable wording,
 * because the FFI layer folds a 401 body into `server` unless it carries an
 * "unauthor" token.
 */
function outcomeFromError(e: unknown): AccountLoginOutcome {
  if (!(e instanceof LxError)) return { ok: false, message: '登录失败，请稍后重试。' }
  if (isOfflineFailure(e)) {
    return { ok: false, message: '无法连接授权服务，请检查网络后重试。' }
  }
  if (e.code === 'rate_limited') {
    return { ok: false, message: '尝试过于频繁，请稍后再试。' }
  }
  if (e.code === 'unauthorized' || e.code === 'forbidden' || e.code === 'not_found') {
    // `not_found` is folded in on purpose: a server that answers an unknown
    // account with 404 must not be distinguishable from a wrong password.
    return { ok: false, message: CREDENTIALS_REJECTED }
  }
  if (/credential|password|login|invalid email|invalid phone|invalid mobile|no such user|unknown user|user.*not.*found|account.*not.*found/i.test(e.message)) {
    return { ok: false, message: CREDENTIALS_REJECTED }
  }
  return { ok: false, message: '登录失败，请稍后重试。' }
}

/**
 * Sign in with an existing account's email/mobile number + password.
 *
 * Never throws: every failure becomes an outcome the form can render, so the
 * user keeps what they typed. `appSlug` scopes the JWT to this app's role.
 */
export async function signInWithPassword(
  identity: LianXiaIdentity | null,
  input: unknown,
): Promise<AccountLoginOutcome> {
  const invalid = validateAccountLogin(input)
  if (invalid) return { ok: false, ...invalid }

  // The payload comes from the renderer, so re-check the types here as well:
  // a non-string field must not reach an SDK call (or `.trim()`).
  const raw = (input ?? {}) as Partial<AccountLoginInput>
  const contact = typeof raw.contact === 'string' ? raw.contact.trim() : ''
  const password = typeof raw.password === 'string' ? raw.password : ''
  const contactKind = contact.includes('@') ? 'email' : 'phone'

  const ctx = identity ? getSessionContext(identity) : null
  if (!ctx || !identity) {
    warn('lianxia', '[lianxia] password sign-in skipped: app not provisioned')
    return { ok: false, message: '授权服务未启用，无法登录账号。' }
  }

  const started = Date.now()
  info('lianxia', '[lianxia] password sign-in started', { contactKind, appSlug: identity.appSlug })
  try {
    const view = await ctx.session.login({
      ...(contactKind === 'email' ? { email: contact } : { phone: contact }),
      password,
      appSlug: identity.appSlug,
    })
    info('lianxia', '[lianxia] password sign-in succeeded', {
      contactKind,
      state: view.state,
      durationMs: Date.now() - started,
    })
    return { ok: true, message: '登录成功。' }
  } catch (err: unknown) {
    warn('lianxia', '[lianxia] password sign-in failed', {
      contactKind,
      appSlug: identity.appSlug,
      durationMs: Date.now() - started,
      error_code: err instanceof LxError ? err.code : 'unexpected',
    })
    return outcomeFromError(err)
  }
}
