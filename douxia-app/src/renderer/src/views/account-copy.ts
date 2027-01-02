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
 *  - Never show any internal identifier (UUID, "token", platform-internal name,
 *    "验签" jargon) — the status card carries user facts only, and none of the
 *    action gates may be inferred from them.
 *  - The license row mirrors `LicenseStatusView.status`; it never re-judges
 *    expiry, so the card and the feature gate can never disagree.
 *  - Action gates key off `AccountStatus.type` (the sign-in authority) and
 *    `LicenseStatusView.status` (the license authority) — never `registered`
 *    or "has the user typed a code" — so the card and the form converge.
 *  - `offlineGrace` is surfaced as a separate hint line (「（离线结果）」)
 *    because a cached verdict is weaker evidence than a fresh online check; it
 *    never overrides the license tone and uses absolute dates only.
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
  | 'identity'

/** Structural account view (the renderer-safe `AccountStatus` shape). */
export interface AccountCardAccount {
  registered: boolean
  type: 'anonymous' | 'oauth' | null
  nickname?: string | null
  email: string | null
  /** Display-safe profile name when supplied by the account status view. */
  displayName?: string | null
  /** Already-masked phone contact (`138****1234`); raw numbers are rejected. */
  maskedPhone?: string | null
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

/** Renderer-safe mirror of the main process's bounded device-identity reason. */
export type AccountCardDeviceIdentityReason =
  | 'keychain_unavailable'
  | 'sdk_unavailable'
  | 'app_not_provisioned'
  | 'none'

export interface AccountCardDeviceIdentity {
  available: boolean
  reason: AccountCardDeviceIdentityReason
}

export interface AccountCardCopyInput {
  accountStatus: AccountCardAccount
  licenseStatus: AccountCardLicense | null
  providerProbe: AccountCardProviderProbe | null
  failedProviders: Array<'github' | 'wechat'>
  /** SDK device-identity availability — never inferred from the orphaned settings blob. */
  deviceIdentity: AccountCardDeviceIdentity | null
}

/** Which action entries the current identity / license state may show. */
export interface AccountCardGates {
  /** Third-party sign-in entries — only while signed out. */
  signInEntries: boolean
  /** The anonymous → full-account upgrade entry row. */
  upgrade: boolean
  /** The sign-out row (button and hint together). */
  signOut: boolean
  /** The activation-code input and redeem button. */
  activation: boolean
  /** The whole license-management card (refresh stays available whenever it renders). */
  licenseManagement: boolean
}

/** Label and hint for the license-management panel. */
export interface AccountCardLicensePanel {
  label: string
  hint: string
}

export interface AccountCardCopy {
  rows: AccountCardRow[]
  /** Action visibility derived from the identity and license state. */
  gates: AccountCardGates
  /** License panel wording for the current license state. */
  licensePanel: AccountCardLicensePanel
  /** Separate offline-result hint line that never changes the license tone. */
  licenseHint: string | null
  /** One line explaining why sign-in entries are unavailable (or null). */
  hint: string | null
  /** Actionable Chinese recovery copy for a degraded device-identity state (or null). */
  diagnostic: string | null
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
  // No completed status yet (loading / IPC failure): keep the neutral gray
  // state so a slow read never flashes a red "no license" verdict. An explicit
  // server `none` is the authoritative no-license verdict and renders red.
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
      // In offlineGrace the day count is omitted (it drifts while offline):
      // the card falls back to the stable term date, never a live countdown.
      if (
        !license.offlineGrace &&
        license.remainingDays != null &&
        Number.isFinite(license.remainingDays)
      ) {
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
    case 'none':
      value = '未获取许可'
      tone = 'danger'
      break
    default:
      value = '状态未知'
      tone = 'info'
  }

  return { ...base, value, tone }
}

/** Separate offline-result line; never modifies the license value or tone. */
function licenseHintFor(license: AccountCardLicense | null): string | null {
  return license?.offlineGrace ? '（离线结果）' : null
}

/** True when the keychain/SDK error makes license verification impossible. */
function identityBlocked(deviceIdentity: AccountCardDeviceIdentity | null): boolean {
  return (
    deviceIdentity?.reason === 'keychain_unavailable' ||
    deviceIdentity?.reason === 'sdk_unavailable'
  )
}

function deviceRow(deviceIdentity: AccountCardDeviceIdentity | null): AccountCardRow {
  const base = { key: 'device' as const, label: '设备', tone: 'info' as const, badge: false }
  if (deviceIdentity?.available) return { ...base, value: '已连接服务' }
  return { ...base, value: '未连接' }
}

/** Actionable recovery copy when a broken identity backend blocks license verification. */
function diagnosticFor(
  license: AccountCardLicense | null,
  deviceIdentity: AccountCardDeviceIdentity | null,
): string | null {
  const licenseMissing = !license || license.status === 'none'
  if (licenseMissing && identityBlocked(deviceIdentity)) {
    return '本机设备凭据无法读取，许可暂无法校验。请更新或重新安装豆匣至与锁定 SDK 匹配的版本后点击「刷新」；请勿重复兑换已使用的激活码。'
  }
  return null
}

function accountRow(account: AccountCardAccount): AccountCardRow {
  return {
    key: 'account',
    label: '账号',
    value: account.type === 'oauth' ? '完整账号' : '仅限本机',
    tone: 'info',
    badge: false,
  }
}

const MASKED_PHONE_SHAPE = /^\d{3}\*{4}\d{4}$/

function safeMaskedPhone(value: string | null | undefined): string | null {
  const trimmed = nonBlank(value)
  return trimmed && MASKED_PHONE_SHAPE.test(trimmed) ? trimmed : null
}

/**
 * One identity row (desktop contract): display name → email → masked phone.
 * Only a signed-in account has an identity to show; when no safe value exists
 * the row is omitted entirely. Raw phone numbers are rejected.
 */
function identityRow(account: AccountCardAccount): AccountCardRow | null {
  if (account.type !== 'oauth') return null
  const value =
    nonBlank(account.displayName) ??
    nonBlank(account.nickname) ??
    nonBlank(account.email) ??
    safeMaskedPhone(account.maskedPhone)
  if (!value) return null
  return { key: 'identity', label: '身份', value, tone: 'info', badge: false }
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
 * Row order is fixed: 授权服务 → 许可 → 设备 → 账号 → 身份.
 * 身份 exists only for a signed-in (`oauth`) account with a display-safe value
 * (display name → email → masked phone); otherwise it is omitted.
 * `gates` / `licensePanel` are derived here too, so the component only reads
 * booleans and strings and every state combination is unit-testable.
 */
export function buildAccountCardCopy(input: AccountCardCopyInput): AccountCardCopy {
  const { accountStatus: account } = input
  const license = input.licenseStatus

  const blocked = identityBlocked(input.deviceIdentity)
  const diagnostic = diagnosticFor(license, input.deviceIdentity)
  const rows: AccountCardRow[] = [
    authorizationServiceRow(input.providerProbe),
    licenseRow(input.licenseStatus),
    deviceRow(input.deviceIdentity),
    accountRow(account),
  ]
  const identity = identityRow(account)
  if (identity) rows.push(identity)

  // Sign-in state is `type === 'oauth'` (never `registered`: `logout` keeps the
  // anonymous identity by design). The license gate follows `status`; a license
  // is device-bound, so signing out must NOT re-open activation.
  const licenseActive = license?.status === 'active'
  return {
    rows,
    gates: {
      signInEntries: account.type !== 'oauth',
      upgrade: account.type === 'anonymous',
      signOut: account.type === 'oauth',
      activation: license !== null && license.status !== 'active' && !blocked,
      licenseManagement: license !== null,
    },
    licensePanel: {
      label: licenseActive || diagnostic ? '许可维护' : '激活码',
      hint: diagnostic
        ? '请更新或重新安装豆匣至与锁定 SDK 匹配的版本，然后点击「刷新」重新校验许可；已兑换的激活码无需重复兑换。'
        : licenseActive
          ? '正式许可已生效，无需再次兑换。'
          : '离线时仍可继续使用已验证的许可；许可过期或被吊销后，采集等功能会受限。',
    },
    licenseHint: licenseHintFor(license),
    hint: hintFor(input, account),
    diagnostic,
  }
}
