/**
 * lianxia/licensing.ts — LianXia license state (Phase 3).
 *
 * The SDK core owns the licensing pipeline now (D1): HTTP, Ed25519 verification
 * against the trust set, CRL evaluation, offline grace and persistence. This
 * module is the app-side facade the renderer/IPC consume:
 *
 *  - **Online** — `refreshLicense` requests the anonymous trial through
 *    `LicenseManager.trialCheck`, the core's fail-closed, Ed25519-verified path
 *    (TODO-031). The app trusts `LicenseView.signatureVerified` instead of
 *    re-verifying with only the baked key (a rotated key lives in the core
 *    keychain cache and would falsely fail a baked-only check — same reasoning
 *    as FaXia's `verifyLicenseGate`).
 *  - **Offline** — when the network check fails, `LicenseManager.restore()` +
 *    `evaluate()` judge the persisted license + cached CRL locally; a verified
 *    `trial`/`active` verdict is cached so the app keeps working offline. The
 *    core's grace verdict cannot keep a *lapsed* term open (an `allowed`
 *    verdict on an already-expired entitlement is discarded, as in FaXia).
 *  - `evaluateLicense` resolves a final status (`trial|active|expired|revoked|
 *    invalid|none`) and `coreFeatureAllowed` / `coreFeatureBlockReason` remain
 *    the gate primitives (Phase E wires them into the UI).
 *  - `activateLicense` redeems an activation key code through the core.
 *
 * Security: this module NEVER holds app_secret (D1). The cache stores only
 * public license metadata (status/expiry); the signature itself stays in the
 * core's own storage.
 */
import type { LicenseView, SliderSolution } from '@lianxia/sdk'
import { info, warn } from '../../shared/logger'
import { loadLianXiaConfig } from './config'
import {
  createLicenseManager,
  getDeviceFingerprint,
  getCurrentSessionView,
  getSessionContext,
  type LianXiaIdentity,
} from './session'

/** Cached license settings key (non-secret — only status/expiry metadata). */
export const LIANXIA_SETTING_LICENSE = 'lianxia_license'

/** Final license status the renderer/the gate consume. */
export type LicenseStatus = 'trial' | 'active' | 'expired' | 'revoked' | 'invalid' | 'none'

/** Persisted license snapshot (mirrors the SDK trial response, offline-restorable). */
export interface LicenseCheckResult {
  license_id?: string
  status: string
  trial_expires_at?: string
  official_expires_at?: string
  remaining_days?: number
  /** True when the SDK judged the state within its offline grace window. */
  offline_grace?: boolean
}

/** Persisted license cache blob (offline-restorable). */
export interface CachedLicense {
  result: LicenseCheckResult
  verified: boolean
  checked_at: string
}

/** Renderer-safe license status view (no signature, no secrets). */
export interface LicenseStatusView {
  status: LicenseStatus
  /** Whether core features are gated open (trial | active). */
  allowed: boolean
  /** Short human-readable reason (zh) for the current status. */
  reason: string
  verified: boolean
  revoked: boolean
  trialExpiresAt: string | null
  /** Official (paid) term end as reported by the core; null = perpetual/none. */
  officialExpiresAt: string | null
  /** True when the core judged this state inside its offline grace window. */
  offlineGrace: boolean
  remainingDays: number | null
  licenseId: string | null
}

/** Family of statuses that unlock the core feature set (P3-2 gate). */
export function coreFeatureAllowed(status: LicenseStatus): boolean {
  return status === 'trial' || status === 'active'
}

const STATUS_REASON: Record<LicenseStatus, string> = {
  trial: '试用中',
  active: '已激活',
  expired: '试用已过期，请兑换正式许可',
  revoked: '许可已被吊销',
  invalid: '许可校验失败，请更新后重试',
  none: '未获取到许可',
}

/**
 * True when an ISO-8601 expiry denotes a term that has already ended. A
 * present-but-unparseable expiry counts as ended (fail-closed: a cache we
 * cannot judge must not keep unlocking features).
 */
function termEnded(expiry: string | undefined, now: Date): boolean {
  if (!expiry) return false
  const ms = new Date(expiry).getTime()
  if (Number.isNaN(ms)) return true
  return ms <= now.getTime()
}

/**
 * The official term end that may actually expire an `active` license.
 *
 * TODO-025 invariant: a term that ended **no later than the moment this cache
 * was written** is not a term. The core's activation response can carry an
 * `official_expires_at` only milliseconds after `checked_at` (the recorded
 * incident: 115 ms). The core itself keeps that license `active` and does not
 * even persist the expiry (`LicenseManager.evaluate()` ⇒ `allowed`), so re-judging
 * it against the wall clock turned every later read into `expired`, locked the
 * gate, and let the anonymous trial check overwrite the paid cache.
 *
 * The two fields come from the same write, so they are compared at one-second
 * resolution: sub-second jitter between them is write noise, and a term that
 * ends in the same second it was issued is an "expires at issuance" artifact,
 * not a real term. A term ending in a later second stays enforceable
 * (`termEnded` then still expires it, fail-closed). Legacy caches without a
 * parseable `checked_at` keep the previous behaviour, and an unparseable expiry
 * is still returned so `termEnded` rejects it.
 */
function effectiveOfficialExpiry(cached: CachedLicense): string | undefined {
  const expiry = cached.result.official_expires_at
  if (!expiry) return undefined
  const checkedMs = Date.parse(cached.checked_at)
  const expiryMs = Date.parse(expiry)
  if (Number.isNaN(checkedMs) || Number.isNaN(expiryMs)) return expiry
  const seconds = (ms: number): number => Math.floor(ms / 1000)
  return seconds(expiryMs) <= seconds(checkedMs) ? undefined : expiry
}

/**
 * Resolve the final status from the cached (already core-verified) snapshot,
 * offline. Revocation wins first (security does not bend offline), then an
 * unverified signature is fail-closed (`invalid`), then expiry is applied to
 * the advertised status — including the **official** expiry of an active
 * license, so a stale cache cannot stay unlocked past the paid term.
 */
export function resolveLicenseStatus(
  cached: CachedLicense | null,
  now: Date = new Date(),
): LicenseStatus {
  if (!cached) return 'none'
  if (cached.result.status === 'revoked') return 'revoked'
  if (!cached.verified) return 'invalid'
  switch (cached.result.status) {
    case 'active':
      return termEnded(effectiveOfficialExpiry(cached), now) ? 'expired' : 'active'
    case 'trial':
      return termEnded(cached.result.trial_expires_at, now) ? 'expired' : 'trial'
    case 'expired':
      return 'expired'
    case 'none':
      return 'none'
    default:
      // `unknown` (and anything the core may add later) must never present as
      // a working license.
      return 'invalid'
  }
}

/** Human reason + gate for a resolved status. */
export function evaluateLicense(
  cached: CachedLicense | null,
  now: Date = new Date(),
): LicenseStatusView {
  const status = resolveLicenseStatus(cached, now)
  let remainingDays: number | null = null
  if (cached?.result.remaining_days != null) remainingDays = cached.result.remaining_days
  else if (cached?.result.status === 'trial' && cached.result.trial_expires_at) {
    const ms = new Date(cached.result.trial_expires_at).getTime() - now.getTime()
    remainingDays = Math.max(0, Math.ceil(ms / 86_400_000))
  }
  const offlineGrace = cached?.result.offline_grace === true
  return {
    status,
    allowed: coreFeatureAllowed(status),
    reason: STATUS_REASON[status],
    verified: cached?.verified ?? false,
    revoked: status === 'revoked',
    trialExpiresAt: cached?.result.trial_expires_at ?? null,
    officialExpiresAt: cached?.result.official_expires_at ?? null,
    offlineGrace,
    // A cached verdict's day count keeps ticking while offline (§2.1⑧) — omit
    // it in offlineGrace so UI falls back to the stable term date instead of a
    // number that drifts away from reality.
    remainingDays: offlineGrace ? null : remainingDays,
    licenseId: cached?.result.license_id ?? null,
  }
}

/** Settings accessor for the (non-secret) license cache. */
export interface SettingsLike {
  get(key: string): string | null
  set(key: string, value: string): void
}

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** Read the cached license (may be absent pre-first-check). */
export function getCachedLicense(settings: SettingsLike): CachedLicense | null {
  return parseJson<CachedLicense>(settings.get(LIANXIA_SETTING_LICENSE))
}

/**
 * Offline license status read (no network) for the renderer / startup.
 */
export function currentLicenseView(settings: SettingsLike, now: Date = new Date()): LicenseStatusView {
  return evaluateLicense(getCachedLicense(settings), now)
}

/** Unified feature-gate verdict — the ONE shape GUI / CLI / core all read (§5/§8). */
export interface LicenseGate {
  /** Whether core features may run under the current license state. */
  allowed: boolean
  /** False when the gate is not evaluating at all (inert integration / e2e): always open, never enforced. */
  enforced: boolean
  /** Human reason when blocked; `null` when allowed or not enforced. */
  reason: string | null
}

/**
 * The single enforcement primitive (fail-closed when provisioned):
 *  - **Unprovisioned** (no identity configured / integration disabled) or the
 *    automated-test mode ⇒ `{ allowed: true, enforced: false }` — the fail-open
 *    branch that keeps inert installs and e2e runs usable (pinned by tests).
 *  - **Provisioned** ⇒ fail-closed: only `trial`/`active` open the feature set;
 *    `none` (no license yet), `invalid` (unverified cache) and the lapsed
 *    states are all rejected with the view's reason.
 * GUI and CLI read the same snapshot through this function, so both agree with
 * the core's persisted state by construction.
 */
export function licenseGate(settings: SettingsLike, now: Date = new Date()): LicenseGate {
  const cfg = loadLianXiaConfig()
  if (process.env.DOUXIA_E2E === '1' || !cfg.enabled || !cfg.appId || !cfg.baseUrl) {
    return { allowed: true, enforced: false, reason: null }
  }
  const view = currentLicenseView(settings, now)
  const allowed = coreFeatureAllowed(view.status)
  return { allowed, enforced: true, reason: allowed ? null : view.reason }
}

/**
 * Main-process gate for core features (P3-2) — string form of `licenseGate`
 * for the existing IPC call sites. A non-null reason blocks the action; when
 * the integration is not provisioned the gate is fail-open (never a reason).
 * @example
 *   const gate = coreFeatureBlockReason({ get: getSetting })
 *   if (gate) return fail('LICENSE_GATE', gate)
 */
export function coreFeatureBlockReason(settings: SettingsLike, now: Date = new Date()): string | null {
  return licenseGate(settings, now).reason
}

/**
 * The LianXia user id bound to the current SDK session — a real id for a
 * signed-in user, the minted anonymous id for an anonymous session, `null`
 * before any session exists. The core binds a license to this id, so every
 * `LicenseManager` construction must carry it: an id mismatch on restore
 * cannot bring a paid license back across restarts (L27).
 */
function currentSessionUserId(): string | null {
  return getCurrentSessionView()?.userId ?? null
}

/** Cache a core verdict read as a `LicenseView` (offline restore path). */
function cacheFromView(view: LicenseView, licenseId?: string): CachedLicense {
  return {
    result: {
      license_id: licenseId,
      status: view.status,
      trial_expires_at: view.trialExpiresAt ?? undefined,
      official_expires_at: view.officialExpiresAt ?? undefined,
      remaining_days: view.remainingDays ?? undefined,
      offline_grace: view.offlineGrace,
    },
    // `signatureVerified` is the core's offline Ed25519 verdict; an unverified
    // cache must never count as a usable license (fail-closed in resolve).
    verified: view.signatureVerified,
    checked_at: new Date().toISOString(),
  }
}

/**
 * Offline verdict from the core's persisted license + cached CRL (the same
 * `restore()` → `evaluate()` → `getView()` pipeline FaXia uses). Returns the
 * cached blob for a definite local verdict only:
 *  - `allowed` ⇒ a **verified** `trial`/`active` view. Anything else (an
 *    unverified signature, or an `allowed` grace verdict on an already-`expired`
 *    term) is not a usable license and yields `null`, so grace can never extend
 *    a lapsed entitlement.
 *  - denied with `license_expired` / `license_revoked` ⇒ that definite verdict
 *    is cached (security and expiry do not bend offline).
 * `null` for `not_found` / `forbidden` / `server` — the caller keeps its
 * previous cache rather than inventing a state.
 */
async function restoreOfflineLicense(identity: LianXiaIdentity, fingerprint: string): Promise<CachedLicense | null> {
  const manager = createLicenseManager(identity, fingerprint, currentSessionUserId())
  if (!manager) return null
  try {
    if (!(await manager.restore())) return null
    const verdict = await manager.evaluate()
    const view = manager.getView()
    if (verdict.allowed) {
      if (!view.signatureVerified) return null
      if (view.status !== 'trial' && view.status !== 'active') return null
      return cacheFromView(view)
    }
    // A revocation verdict is respected even without a signature (fail-closed).
    if (verdict.reason === 'license_revoked') {
      if (view.status === 'none' || view.status === 'unknown') return null
      return cacheFromView(view)
    }
    // An expiry the core could not verify must not overwrite a known-good cache
    // (it would otherwise surface as `invalid`, which the gate lets through).
    if (verdict.reason === 'license_expired') {
      if (!view.signatureVerified) return null
      if (view.status === 'none' || view.status === 'unknown') return null
      return cacheFromView(view)
    }
    return null
  } catch {
    return null
  }
}

/**
 * A refresh must never downgrade a verified active license to a weaker state.
 * An anonymous trial check that does not know about a redeemed key reports
 * `trial`/`none`/unverified, or even `expired` **based on the trial's own
 * expiry** — none of those may revoke a paid entitlement. A real downgrade must
 * come with the official term having ended (or a `revoked` verdict).
 */
const NON_DOWNGRADING: ReadonlySet<LicenseStatus> = new Set(['trial', 'none', 'invalid'])

function keepsPreviousActive(previous: CachedLicense | null, fresh: CachedLicense, now = new Date()): boolean {
  if (!previous) return false
  if (resolveLicenseStatus(previous, now) !== 'active') return false
  const freshStatus = resolveLicenseStatus(fresh, now)
  if (NON_DOWNGRADING.has(freshStatus)) return true
  // Trial-only expiry: no official term ⇒ not a downgrade of a paid license.
  if (freshStatus === 'expired' && !fresh.result.official_expires_at) return true
  return false
}

/**
 * Continue a slider escalation for the anonymous trial (Phase E).
 *
 * The core's `LicenseManager.trialCheck` cannot carry a solution (no
 * `licenseTrialCheckWithSlider` native entry), so the continuation goes
 * through the SDK-documented seam `client.anonymousTrialCheckWithSlider` —
 * the SAME native core pipeline that runs the plain check, with the solution
 * bound to the challenge token. The response is the core-processed wire form;
 * per the SDK's adoption contract (FaXia 方案A) a signed license document in
 * the response IS the core's adopted verdict — signature present ⇔ adopted —
 * so the view maps that onto `signatureVerified` instead of re-verifying with
 * only the baked key.
 */
async function trialCheckWithSlider(
  identity: LianXiaIdentity,
  fingerprint: string,
  solution: SliderSolution,
): Promise<LicenseView> {
  const ctx = getSessionContext(identity)
  if (!ctx) throw new Error('lianxia: SDK session unavailable')
  const r = await ctx.client.anonymousTrialCheckWithSlider(fingerprint, solution)
  const signed = !!(r.license?.signature || r.license_signature)
  info('lianxia', '[lianxia] trial check continued with slider solution', {
    status: r.status,
    signed,
  })
  return {
    status: (r.status as LicenseView['status']) ?? 'unknown',
    trialExpiresAt: r.trial_expires_at ?? null,
    officialExpiresAt: null,
    remainingDays: r.remaining_days ?? null,
    offlineGrace: false,
    signatureVerified: signed,
  }
}

/**
 * Refresh the license from LianXia, cache the result and return the resolved
 * view. Best-effort: any network failure falls back to the core's offline
 * verdict, then to the previous cache.
 *
 * The trial goes through `LicenseManager.trialCheck`, the core's FAIL-CLOSED,
 * Ed25519-verified path (TODO-031) — never `client.anonymousTrialCheck`, whose
 * response the core does not verify. The cached `verified` flag is therefore
 * the core's verdict, not the mere presence of a signature.
 *
 * @throws SliderRequiredError when the server escalates to a slider CAPTCHA.
 *         The caller (runWithSlider) resolves the challenge and retries this
 *         refresh WITH the solution; the retry continues the escalation
 *         through `anonymousTrialCheckWithSlider` — the same native core
 *         pipeline (SDK contract: "retry the SAME SDK call with the
 *         solution"), so the fail-closed property is preserved: the solution
 *         never bypasses verification, it only unblocks the request.
 * @param identity `null` when unprovisioned — degrades to the offline view.
 * @param sliderSolution continues a slider escalation (Phase E); omit on the
 *        first attempt.
 */
export async function refreshLicense(
  identity: LianXiaIdentity | null,
  settings: SettingsLike,
  sliderSolution?: SliderSolution,
): Promise<LicenseStatusView> {
  if (!identity) {
    warn('lianxia', '[lianxia] license refresh skipped: app not provisioned')
    return currentLicenseView(settings)
  }
  const device = await getDeviceFingerprint(identity)
  if (!device) {
    warn('lianxia', '[lianxia] license refresh skipped: SDK session unavailable')
    return currentLicenseView(settings)
  }
  const manager = createLicenseManager(identity, device.fingerprint, currentSessionUserId())
  if (!manager) {
    warn('lianxia', '[lianxia] license refresh skipped: license manager unavailable')
    return currentLicenseView(settings)
  }
  try {
    const view = sliderSolution
      ? await trialCheckWithSlider(identity, device.fingerprint, sliderSolution)
      : await manager.trialCheck(device.fingerprint)
    const previous = getCachedLicense(settings)
    // The SDK view carries no license id; keep the previously known one so the
    // 许可证 panel does not lose it on refresh.
    const fresh = cacheFromView(view, previous?.result.license_id)
    // Never let a plain trial/none/unverified answer overwrite a verified
    // `active` cache: a fresh trial check must not revoke a paid entitlement.
    // Definite downgrades (expired / revoked) still win.
    if (keepsPreviousActive(previous, fresh)) {
      info('lianxia', '[lianxia] license refresh kept verified active cache', {
        fresh_status: fresh.result.status,
      })
      return evaluateLicense(previous)
    }
    settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(fresh))
    info('lianxia', '[lianxia] license refreshed', {
      status: view.status,
      verified: fresh.verified,
    })
    return evaluateLicense(fresh)
  } catch (err: unknown) {
    const name = err instanceof Error ? err.name : ''
    if (name === 'SliderRequiredError') {
      info('lianxia', '[lianxia] slider challenge required (license trial)')
      throw err
    }
    const offline = await restoreOfflineLicense(identity, device.fingerprint)
    if (offline) {
      const previous = getCachedLicense(settings)
      if (keepsPreviousActive(previous, offline)) {
        info('lianxia', '[lianxia] offline verdict kept verified active cache', {
          offline_status: offline.result.status,
        })
        return evaluateLicense(previous)
      }
      if (!offline.result.license_id && previous?.result.license_id) {
        offline.result.license_id = previous.result.license_id
      }
      settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(offline))
      info('lianxia', '[lianxia] license verdict derived offline (cache)', {
        status: offline.result.status,
        verified: offline.verified,
      })
      return evaluateLicense(offline)
    }
    warn('lianxia', '[lianxia] license refresh failed (offline cache retained)', {
      error: err instanceof Error ? err.message : String(err),
    })
    return currentLicenseView(settings)
  }
}

/**
 * Redeem an activation key code for a formal license (online). The core
 * verifies + persists the returned license, so its view is authoritative and
 * cached directly; the refresh downgrade guard keeps a later anonymous trial
 * check from overwriting it.
 * @throws when unprovisioned or the core rejects the redemption (the IPC
 *         handler surfaces the message to the UI).
 */
export async function activateLicense(
  identity: LianXiaIdentity | null,
  settings: SettingsLike,
  keyCode: string,
): Promise<LicenseStatusView> {
  if (!identity) throw new Error('lianxia: app not provisioned (no app_id)')
  const device = await getDeviceFingerprint(identity)
  if (!device) throw new Error('lianxia: device identity unavailable')
  const manager = createLicenseManager(identity, device.fingerprint, currentSessionUserId())
  if (!manager) throw new Error('lianxia: app not provisioned (no app_id)')
  const view = await manager.activate(keyCode)
  const cached = cacheFromView(view, getCachedLicense(settings)?.result.license_id)
  settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(cached))
  info('lianxia', '[lianxia] activation processed', {
    status: view.status,
    verified: view.signatureVerified,
  })
  return evaluateLicense(cached)
}
