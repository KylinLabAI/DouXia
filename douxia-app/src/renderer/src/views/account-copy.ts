/**
 * account-copy.ts — status derivation + end-user wording for the Account card.
 *
 * The Account page is a readability surface, not a source of truth: every value
 * here is derived from the renderer-safe views the main process already returns
 * (`AccountStatus`, `LicenseStatusView`, the provider probe). Keeping the
 * derivation in one pure module means the card only renders rows, and the whole
 * wording can be pinned by unit tests.
 *
 * Rules that matter:
 *  - Never show an internal term (UUID in the grid, "token", "验签", the platform
 *    name) — the user reads plain facts only.
 *  - The license row mirrors `LicenseStatusView.status`; it never re-judges
 *    expiry, so the card and the feature gate can never disagree.
 *  - `offlineGrace` is surfaced as 「（离线结果）」 because a cached verdict is
 *    weaker evidence than a fresh online check.
 *
 * No Vue / Element Plus / `window.api` / DOM access: this file must stay callable
 * from a plain unit test.
 */

/** Visual emphasis for a row (maps 1:1 onto `el-tag :type`). */
export type AccountCardTone = 'success' | 'warning' | 'danger' | 'info'

/** One label/value line in the status grid. */
export interface AccountCardRow {
  /** Stable key for `v-for` (also the order in the grid). */
  key: AccountCardKey
  label: string
  value: string
  tone: AccountCardTone
  /** True when the value renders as a tag; plain-text rows carry no badge. */
  badge: boolean
}

export type AccountCardKey =
  | 'authorization-service'
  | 'license'
  | 'device'
  | 'account'
  | 'sign-in'
  | 'name'
  | 'email'

/** Structural account view (the renderer-safe `AccountStatus` shape). */
export interface AccountCardAccount {
  registered: boolean
  type: 'anonymous' | 'oauth' | null
  userId: string | null
  nickname: string | null
  email: string | null
}

/** Structural license view (the renderer-safe `LicenseStatusView` shape). */
export interface AccountCardLicense {
  status: string
  allowed: boolean
  verified: boolean
  remainingDays: number | null
  trialExpiresAt: string | null
  officialExpiresAt: string | null
  offlineGrace: boolean
}

export type AccountCardProviderProbe =
  | { kind: 'available'; providers: { github: boolean; wechat: boolean } }
  | { kind: 'unreachable' }
  | { kind: 'unknown' }

export interface AccountCardCopyInput {
  accountStatus: AccountCardAccount
  licenseStatus: AccountCardLicense | null
  providerProbe: AccountCardProviderProbe | null
  failedProviders: Array<'github' | 'wechat'>
}

export interface AccountCardCopy {
  rows: AccountCardRow[]
  /** Account UUID shown outside the grid, only for a signed-in account. */
  accountId: string | null
  /** One line explaining why sign-in entries are unavailable (or null). */
  hint: string | null
}

/** ISO-8601 → `YYYY-MM-DD` in the user's local zone (raw value if unparseable). */
function formatDay(iso: string): string {
  const d = new Date(iso)
  if (Number.isNaN(d.getTime())) return iso
  const pad = (n: number): string => String(n).padStart(2, '0')
  return `${d.getFullYear()}-${pad(d.getMonth() + 1)}-${pad(d.getDate())}`
}

function nonBlank(value: string | null | undefined): string | null {
  if (typeof value !== 'string') return null
  const trimmed = value.trim()
  return trimmed.length > 0 ? trimmed : null
}

function authorizationServiceRow(probe: AccountCardProviderProbe | null): AccountCardRow {
  const base = { key: 'authorization-service' as const, label: '授权服务', badge: true }
  if (!probe) return { ...base, value: '检测中…', tone: 'info' }
  switch (probe.kind) {
    case 'available':
      return { ...base, value: '可连接', tone: 'success' }
    case 'unreachable':
      return { ...base, value: '暂不可达', tone: 'danger' }
    default:
      return { ...base, value: '状态未知', tone: 'info' }
  }
}

function licenseRow(license: AccountCardLicense | null): AccountCardRow {
  const base = { key: 'license' as const, label: '许可', badge: true }
  if (!license) return { ...base, value: '未获取许可', tone: 'info' }

  let value: string
  let tone: AccountCardTone
  switch (license.status) {
    case 'active':
      if (license.officialExpiresAt) {
        value = `正式许可 · 有效期至 ${formatDay(license.officialExpiresAt)}`
      } else {
        value = '正式许可 · 永久'
      }
      tone = 'success'
      break
    case 'trial':
      if (license.remainingDays != null && Number.isFinite(license.remainingDays)) {
        value = `试用中 · 剩余 ${license.remainingDays} 天`
      } else if (license.trialExpiresAt) {
        value = `试用中 · 有效期至 ${formatDay(license.trialExpiresAt)}`
      } else {
        value = '试用中'
      }
      tone = 'warning'
      break
    case 'expired':
      value = '已过期'
      tone = 'danger'
      break
    case 'revoked':
      value = '已吊销'
      tone = 'danger'
      break
    case 'invalid':
      value = '许可校验失败'
      tone = 'danger'
      break
    default:
      value = '未获取许可'
      tone = 'info'
  }

  if (license.offlineGrace && (license.status === 'trial' || license.status === 'active')) {
    return { ...base, value: `${value}（离线结果）`, tone: 'warning' }
  }
  return { ...base, value, tone }
}

function deviceRow(account: AccountCardAccount, license: AccountCardLicense | null): AccountCardRow {
  const registered = account.registered === true || license?.verified === true
  return {
    key: 'device',
    label: '设备',
    value: registered ? '已登记' : '未连接',
    tone: 'info',
    badge: false,
  }
}

function accountRow(account: AccountCardAccount): AccountCardRow {
  return {
    key: 'account',
    label: '账号',
    value: account.type === 'oauth' ? '正式账号' : '试用账号',
    tone: 'info',
    badge: false,
  }
}

function signInRow(account: AccountCardAccount): AccountCardRow {
  if (account.type !== 'oauth') {
    return { key: 'sign-in', label: '登录状态', value: '未登录', tone: 'info', badge: false }
  }
  // Prefer the nickname; fall back to the email so the row is never a bare
  // "已登录" when either display value is known.
  const who = nonBlank(account.nickname) ?? nonBlank(account.email)
  return {
    key: 'sign-in',
    label: '登录状态',
    value: who ? `已登录（${who}）` : '已登录',
    tone: 'info',
    badge: false,
  }
}

function hintFor(input: AccountCardCopyInput, account: AccountCardAccount): string | null {
  if (input.providerProbe?.kind === 'unreachable') {
    return '暂时无法连接登录服务，请点击「重试」。'
  }
  if (account.type === 'oauth') return null
  const anyFailed = input.failedProviders.length > 0
  const anyDisabled =
    input.providerProbe?.kind === 'available' &&
    (!input.providerProbe.providers.github || !input.providerProbe.providers.wechat)
  return anyFailed || anyDisabled ? '管理员尚未启用该登录方式。' : null
}

/**
 * Derive the whole Account status card from the renderer-safe views.
 *
 * Row order is fixed: 授权服务 → 许可 → 设备 → 账号 → 登录状态 → 名称 → 邮箱.
 * 名称/邮箱 exist only for a signed-in (`oauth`) account with a non-blank value.
 */
export function buildAccountCardCopy(input: AccountCardCopyInput): AccountCardCopy {
  const { accountStatus: account } = input
  const signedIn = account.type === 'oauth'
  const nickname = signedIn ? nonBlank(account.nickname) : null
  const email = signedIn ? nonBlank(account.email) : null

  const rows: AccountCardRow[] = [
    authorizationServiceRow(input.providerProbe),
    licenseRow(input.licenseStatus),
    deviceRow(account, input.licenseStatus),
    accountRow(account),
    signInRow(account),
  ]
  if (nickname) {
    rows.push({ key: 'name', label: '名称', value: nickname, tone: 'info', badge: false })
  }
  if (email) {
    rows.push({ key: 'email', label: '邮箱', value: email, tone: 'info', badge: false })
  }

  return {
    rows,
    accountId: signedIn ? nonBlank(account.userId) : null,
    hint: hintFor(input, account),
  }
}
