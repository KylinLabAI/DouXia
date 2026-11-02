/**
 * lianxia/licensing.ts — LianXia license management (Phase 3).
 *
 * Implements the Layer-1 anonymous-trial → offline-verified license flow
 * (see docs/engineering/module/lianxia-integration.md §2.3, §2.4, Phase 3):
 *
 *  - `anonymousTrialCheck` (network) fetches the current license result and the
 *    platform CRL; both are cached in settings (non-secret) so the app stays
 *    fully usable offline.
 *  - Offline **Ed25519 verification** (`verifyLicenseSignature`) proves a license
 *    was issued by the platform (public key is the packed-in `publicKeyHex`);
 *    the canonical message + `+00:00` UTC trial normalization exactly match the
 *    LianXia SDK (`sdk/ts/src/licensing.ts`).
 *  - `isRevoked` + the cached CRL locally reject revoked licenses without a
 *    network round-trip.
 *  - `evaluateLicense` resolves a final status (`trial|active|expired|revoked|
 *    invalid|none`) and a `coreFeatureAllowed` gate primitive for P3-2. Gate
 *    enforcement is intentionally NOT wired into shared vendor handlers — the
 *    renderer reads this status and disables license-restricted actions.
 *  - `activateLicense` redeems an activation key code for a formal license.
 *
 * Security: this module NEVER holds app_secret (D1). Licenses/CRL are cached
 * in plain settings (non-sensitive), while the OAuth bearer token that anchors
 * entitlement stays in secretStore (see auth.ts). Signature verification is
 * dependency-free (Node `crypto` ed25519), fail-closed: any malformed sig/key
 * is treated as an invalid license.
 */
import { createPublicKey, verify as edVerify } from 'crypto'
import { info, warn } from '../../shared/logger'
import type { LianXiaClient } from './client'

/** Cached license settings key (non-secret — only signature/status/expiry). */
export const LIANXIA_SETTING_LICENSE = 'lianxia_license'
/** Cached CRL settings key (non-secret — public revocation list). */
export const LIANXIA_SETTING_CRL = 'lianxia_crl'

/** Final license status the renderer/the gate consume. */
export type LicenseStatus = 'trial' | 'active' | 'expired' | 'revoked' | 'invalid' | 'none'

/** Raw license result returned by LianXia (mirrors the SDK `LicenseCheckResult`). */
export interface LicenseCheckResult {
  license_id?: string
  status: string
  trial_expires_at?: string
  remaining_days?: number
  license_signature?: string
  message?: string
}

/** Certificate Revocation List cache (mirrors the SDK `CrlData`). */
export interface CrlData {
  app_id: string
  entries: Array<{ license_id: string; revoked_at: string; reason?: string }>
  generated_at: string
}

/** Result of an activation-key redemption. */
export interface ActivateResult {
  license_id?: string
  status: string
  trial_expires_at?: string
  remaining_days?: number
  activated_at?: string
  license_signature?: string
  message: string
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
 * Build the canonical message signed by the platform. MUST match the LianXia
 * SDK exactly: `${licenseId}|${appId}|${status}|${canonicalTrial}|${fingerprint}`,
 * where the trial timestamp's trailing `Z` is re-rendered as `+00:00` (chrono
 * `to_rfc3339` form the server signs with). See sdk/ts/src/licensing.ts.
 */
export function canonicalLicenseMessage(params: {
  licenseId: string
  appId: string
  status: string
  trialExpiresAt?: string
  fingerprint: string
}): string {
  const trial = params.trialExpiresAt || 'none'
  const canonicalTrial = trial.replace(/[zZ]$/, '+00:00')
  return `${params.licenseId}|${params.appId}|${params.status}|${canonicalTrial}|${params.fingerprint}`
}

/** Wrap a raw Ed25519 public key (32 bytes) into SubjectPublicKeyInfo DER. */
function spkiEd25519(rawPub: Buffer): Buffer {
  // DER SPKI prefix for algorithm 1.3.101.112 (id-Ed25519).
  return Buffer.concat([Buffer.from('302a300506032b6570032100', 'hex'), rawPub])
}

/**
 * Verify an Ed25519 license signature offline. Dependency-free (Node crypto).
 * Fail-closed: wrong lengths / malformed input / any throw → `false`.
 * @param params license fields (fingerprint = stable device_id for trial checks)
 * @param signatureHex hex Ed25519 signature (64 bytes)
 * @param publicKeyHex hex platform Ed25519 public key (32 bytes)
 */
export async function verifyLicenseSignature(
  params: { licenseId: string; appId: string; status: string; trialExpiresAt?: string; fingerprint: string },
  signatureHex: string,
  publicKeyHex: string,
): Promise<boolean> {
  try {
    const pubRaw = Buffer.from(publicKeyHex || '', 'hex')
    const sig = Buffer.from(signatureHex || '', 'hex')
    if (pubRaw.length !== 32 || sig.length !== 64) return false
    const msg = Buffer.from(canonicalLicenseMessage(params), 'utf8')
    const key = createPublicKey({ key: spkiEd25519(pubRaw), format: 'der', type: 'spki' })
    // Ed25519 uses a fixed internal SHA-512; pass `null` (a named digest, e.g.
    // 'ed25519', raises ERR_CRYPTO_INVALID_DIGEST).
    return edVerify(null, msg, key, sig)
  } catch {
    return false
  }
}

/** Offline check whether a license_id appears in the CRL. */
export function isRevoked(crl: CrlData | null, licenseId: string): boolean {
  return !!crl && crl.entries.some((e) => e.license_id === licenseId)
}

/**
 * Resolve the final status against the (already-verified) cached result and CRL,
 * offline. Signature verification happens at refresh time and is stored in the
 * cache; here we only apply expiry + revocation logic.
 */
export function resolveLicenseStatus(
  cached: CachedLicense | null,
  crl: CrlData | null,
  now: Date = new Date(),
): LicenseStatus {
  if (!cached) return 'none'
  const { result, verified } = cached
  const licenseId = result.license_id
  if (licenseId && isRevoked(crl, licenseId)) return 'revoked'
  if (!verified) return 'invalid'
  if (result.status === 'active') return 'active'
  if (result.status === 'trial') {
    const expiry = result.trial_expires_at
    if (expiry && new Date(expiry).getTime() <= now.getTime()) return 'expired'
    return 'trial'
  }
  return 'invalid'
}

/** Human reason + gate for a resolved status. */
export function evaluateLicense(
  cached: CachedLicense | null,
  crl: CrlData | null,
  now: Date = new Date(),
): LicenseStatusView {
  const status = resolveLicenseStatus(cached, crl, now)
  const licenseId = cached?.result.license_id ?? null
  const revoked = !!licenseId && isRevoked(crl, licenseId)
  let remainingDays: number | null = null
  if (cached?.result.remaining_days != null) remainingDays = cached.result.remaining_days
  else if (cached?.result.status === 'trial' && cached.result.trial_expires_at) {
    const ms = new Date(cached.result.trial_expires_at).getTime() - now.getTime()
    remainingDays = Math.max(0, Math.ceil(ms / 86_400_000))
  }
  return {
    status,
    allowed: coreFeatureAllowed(status),
    reason: STATUS_REASON[status],
    verified: cached?.verified ?? false,
    revoked,
    trialExpiresAt: cached?.result.trial_expires_at ?? null,
    remainingDays,
    licenseId,
  }
}

/** Settings accessor for the (non-secret) license/CRL caches. */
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

/** Read the cached CRL (may be absent pre-first-fetch). */
export function getCachedCrl(settings: SettingsLike): CrlData | null {
  return parseJson<CrlData>(settings.get(LIANXIA_SETTING_CRL))
}

/**
 * Offline license status read (no network) for the renderer / startup.
 */
export function currentLicenseView(settings: SettingsLike, now: Date = new Date()): LicenseStatusView {
  return evaluateLicense(getCachedLicense(settings), getCachedCrl(settings), now)
}

/**
 * Main-process gate for core features (P3-2). Returns a human reason ONLY when
 * the cache records an **expired** or **revoked** license — the two states that
 * must restrict 采集/批量整理/导出. Unprovisioned (`none`), unverified
 * (`invalid`) and trial/active are NOT blocked, so first-launch offline and
 * unprovisioned use are never locked out. Returns `null` when the action may run.
 * @example
 *   const gate = coreFeatureBlockReason({ get: getSetting })
 *   if (gate) return fail('LICENSE_GATE', gate)
 */
export function coreFeatureBlockReason(settings: SettingsLike, now: Date = new Date()): string | null {
  const view = currentLicenseView(settings, now)
  if (view.status === 'expired' || view.status === 'revoked') return view.reason
  return null
}

/**
 * Refresh the license + CRL from LianXia, verify the returned license signature
 * offline, cache everything, and return the resolved view. Best-effort: any
 * network/verify failure keeps the previous cache and returns the offline view.
 * @param client may be `null` when unprovisioned — degrades to offline view.
 * @param deviceId stable device fingerprint (anchors trial entitlement)
 * @param appId app id (signed field + CRL slug)
 * @param publicKeyHex platform Ed25519 pubkey for offline verification
 * @param attachToken optional callback to bind the anonymous/OAuth bearer
 */
export async function refreshLicense(
  client: LianXiaClient | null,
  settings: SettingsLike,
  device: { device_id: string },
  appId: string,
  publicKeyHex: string,
  attachToken?: (c: LianXiaClient) => void,
): Promise<LicenseStatusView> {
  if (!client) {
    warn('lianxia', '[lianxia] license refresh skipped: app not provisioned (no client)')
    return currentLicenseView(settings)
  }
  attachToken?.(client)
  try {
    const crl = await client.getCrl(appId)
    settings.set(LIANXIA_SETTING_CRL, JSON.stringify(crl))

    const result = await client.anonymousTrialCheck(device.device_id)
    const reqAppId = appId || crl.app_id

    let verified = false
    let candidate = result
    // A returned signature must verify against the platform key offline.
    if (result.license_signature && publicKeyHex) {
      verified = await verifyLicenseSignature(
        {
          licenseId: result.license_id ?? '',
          appId: reqAppId,
          status: result.status,
          trialExpiresAt: result.trial_expires_at,
          fingerprint: device.device_id,
        },
        result.license_signature,
        publicKeyHex,
      )
    }
    const cached: CachedLicense = { result: candidate, verified, checked_at: new Date().toISOString() }
    settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(cached))
    info('lianxia', '[lianxia] license refreshed', {
      status: result.status,
      verified,
      revoked: isRevoked(crl, result.license_id ?? ''),
    })
    return evaluateLicense(cached, crl, new Date())
  } catch (err: any) {
    warn('lianxia', '[lianxia] license refresh failed (offline cache retained)', {
      error: err?.message ?? String(err),
    })
    return currentLicenseView(settings)
  }
}

/**
 * Redeem an activation key code for a formal license (online). On success the
 * returned signed license is cached and reverified offline like the trial flow.
 * @throws when unprovisioned or the server rejects the redemption (caller
 *         surfaces the message to the UI).
 */
export async function activateLicense(
  client: LianXiaClient | null,
  settings: SettingsLike,
  device: { device_id: string },
  appId: string,
  publicKeyHex: string,
  keyCode: string,
  attachToken?: (c: LianXiaClient) => void,
): Promise<LicenseStatusView> {
  if (!client) throw new Error('lianxia: app not provisioned (no app_id)')
  attachToken?.(client)
  const res = await client.activateLicense(device.device_id, keyCode)

  let verified = false
  if (res.license_signature && publicKeyHex) {
    verified = await verifyLicenseSignature(
      {
        licenseId: res.license_id ?? '',
        appId,
        status: res.status,
        fingerprint: device.device_id,
      },
      res.license_signature,
      publicKeyHex,
    )
  }
  const result: LicenseCheckResult = {
    license_id: res.license_id,
    status: res.status,
    trial_expires_at: res.trial_expires_at,
    remaining_days: res.remaining_days,
    license_signature: res.license_signature,
    message: res.message,
  }
  const cached: CachedLicense = { result, verified, checked_at: new Date().toISOString() }
  settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(cached))
  info('lianxia', '[lianxia] activation processed', { status: res.status, verified })
  return evaluateLicense(cached, getCachedCrl(settings), new Date())
}