import { describe, it, expect } from 'vitest'
import { generateKeyPairSync, sign } from 'crypto'
import {
  canonicalLicenseMessage,
  verifyLicenseSignature,
  isRevoked,
  resolveLicenseStatus,
  evaluateLicense,
  currentLicenseView,
  coreFeatureBlockReason,
  refreshLicense,
  activateLicense,
  coreFeatureAllowed,
  LIANXIA_SETTING_LICENSE,
  LIANXIA_SETTING_CRL,
  type CachedLicense,
  type CrlData,
  type LicenseCheckResult,
} from '../src/main/lianxia/licensing'
import type { LianXiaClient } from '../src/main/lianxia/client'

/**
 * LianXia Phase 3 — pure-unit coverage for offline Ed25519 verification, CRL
 * revocation, status evaluation, and cache/activation flows. Pure/injected so
 * it runs in plain vitest without Electron.
 */

const APP_ID = 'app-lx-1'

/** Mint an Ed25519 keypair + helpers using Node's crypto (dependency-free like the impl). */
function makeKeyPair() {
  const { publicKey, privateKey } = generateKeyPairSync('ed25519')
  // SPKI DER: last 32 bytes are the raw Ed25519 public key.
  const spki = publicKey.export({ format: 'der', type: 'spki' }) as Buffer
  const pubHex = spki.subarray(spki.length - 32).toString('hex')
  return { publicKey, privateKey, pubHex }
}

/** Sign a canonical list of license fields; returns hex sig over the canonical message. */
function signLicense(keyPair: ReturnType<typeof makeKeyPair>, params: { licenseId: string; status: string; trialExpiresAt?: string }) {
  const msg = Buffer.from(canonicalLicenseMessage({ ...params, appId: APP_ID, fingerprint: 'dev-1' }), 'utf8')
  return sign(null, msg, keyPair.privateKey).toString('hex')
}

class StubSettings {
  map = new Map<string, string>()
  get(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  set(key: string, value: string): void {
    this.map.set(key, value)
  }
}

class FakeClient {
  crl: CrlData = { app_id: APP_ID, entries: [], generated_at: new Date().toISOString() }
  result: LicenseCheckResult = { license_id: 'lic-1', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z', remaining_days: 365, license_signature: '' }
  activateRes: any = undefined
  calls: string[] = []

  async getCrl(): Promise<CrlData> {
    this.calls.push('getCrl')
    return this.crl
  }
  async anonymousTrialCheck(): Promise<LicenseCheckResult> {
    this.calls.push('trialCheck')
    return this.result
  }
  async activateLicense(_fp: string, _code: string): Promise<any> {
    this.calls.push('activate')
    return this.activateRes
  }
}

describe('lianxia canonical message', () => {
  it('normalizes a trailing Z to +00:00 (server chrono to_rfc3339 signed form)', () => {
    const msg = canonicalLicenseMessage({
      licenseId: 'lic-1',
      appId: 'app-x',
      status: 'trial',
      trialExpiresAt: '2026-09-02T12:00:00Z',
      fingerprint: 'fp',
    })
    expect(msg).toBe('lic-1|app-x|trial|2026-09-02T12:00:00+00:00|fp')
  })

  it('defaults a missing trial timestamp to "none"', () => {
    const msg = canonicalLicenseMessage({ licenseId: 'lic-1', appId: 'app-x', status: 'active', fingerprint: 'fp' })
    expect(msg).toContain('|none|')
  })
})

describe('lianxia offline Ed25519 verification', () => {
  const kp = makeKeyPair()

  it('accepts a valid platform signature', async () => {
    const sig = signLicense(kp, { licenseId: 'lic-1', status: 'trial', trialExpiresAt: '2099-01-01T00:00:00Z' })
    const ok = await verifyLicenseSignature(
      { licenseId: 'lic-1', appId: APP_ID, status: 'trial', trialExpiresAt: '2099-01-01T00:00:00Z', fingerprint: 'dev-1' },
      sig,
      kp.pubHex,
    )
    expect(ok).toBe(true)
  })

  it('rejects a signature over tampered fields', async () => {
    const sig = signLicense(kp, { licenseId: 'lic-1', status: 'trial', trialExpiresAt: '2099-01-01T00:00:00Z' })
    const ok = await verifyLicenseSignature(
      { licenseId: 'lic-1', appId: APP_ID, status: 'active', trialExpiresAt: '2099-01-01T00:00:00Z', fingerprint: 'dev-1' },
      sig,
      kp.pubHex,
    )
    expect(ok).toBe(false)
  })

  it('is fail-closed on malformed signature / key / missing pubkey', async () => {
    expect(await verifyLicenseSignature({ licenseId: 'a', appId: APP_ID, status: 'trial', fingerprint: 'd' }, 'abcd', kp.pubHex)).toBe(false)
    expect(await verifyLicenseSignature({ licenseId: 'a', appId: APP_ID, status: 'trial', fingerprint: 'd' }, kp.pubHex.length ? '00'.repeat(64) : 'x', '')).toBe(false)
    expect(await verifyLicenseSignature({ licenseId: 'a', appId: APP_ID, status: 'trial', fingerprint: 'd' }, '', kp.pubHex)).toBe(false)
  })
})

describe('lianxia CRL revocation', () => {
  it('flags a license_id present in the CRL', () => {
    const crl: CrlData = { app_id: APP_ID, entries: [{ license_id: 'lic-bad', revoked_at: new Date().toISOString() }], generated_at: new Date().toISOString() }
    expect(isRevoked(crl, 'lic-bad')).toBe(true)
    expect(isRevoked(crl, 'lic-ok')).toBe(false)
    expect(isRevoked(null, 'lic-ok')).toBe(false)
  })
})

describe('lianxia status evaluation', () => {
  const kp = makeKeyPair()
  const now = new Date('2026-09-02T00:00:00Z')

  function cached(over: Partial<LicenseCheckResult>): CachedLicense {
    return { result: { license_id: 'lic-1', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z', ...over }, verified: true, checked_at: now.toISOString() }
  }

  it('trial → active status mapping', () => {
    expect(resolveLicenseStatus(cached({ status: 'active' }), null, now)).toBe('active')
    expect(resolveLicenseStatus(cached({ status: 'trial' }), null, now)).toBe('trial')
  })

  it('flags an expired trial offline', () => {
    const c = cached({ status: 'trial', trial_expires_at: '2020-01-01T00:00:00Z' })
    expect(resolveLicenseStatus(c, null, now)).toBe('expired')
    expect(coreFeatureAllowed('expired')).toBe(false)
  })

  it('inverts verified=false to invalid (security: unverifiable ⇒ reject)', () => {
    expect(resolveLicenseStatus({ result: cached({}).result, verified: false, checked_at: now.toISOString() }, null, now)).toBe('invalid')
  })

  it('none when nothing is cached', () => {
    expect(resolveLicenseStatus(null, null, now)).toBe('none')
    expect(currentLicenseView(new StubSettings()).status).toBe('none')
  })

  it('revoked beats everything when the id is in the CRL', () => {
    const crl: CrlData = { app_id: APP_ID, entries: [{ license_id: 'lic-1', revoked_at: now.toISOString() }], generated_at: now.toISOString() }
    expect(resolveLicenseStatus(cached({ status: 'active' }), crl, now)).toBe('revoked')
    const view = evaluateLicense(cached({ status: 'active' }), crl, now)
    expect(view.status).toBe('revoked')
    expect(view.revoked).toBe(true)
    expect(view.allowed).toBe(false)
  })

  it('exposes remaining days / expiry to the renderer view', () => {
    const view = evaluateLicense(cached({ status: 'trial', remaining_days: 9 }), null, now)
    expect(view.status).toBe('trial')
    expect(view.allowed).toBe(true)
    expect(view.remainingDays).toBe(9)
    expect(view.trialExpiresAt).toBe('2099-01-01T00:00:00Z')
    expect(view.licenseId).toBe('lic-1')
  })
})

describe('lianxia license refresh (cache + offline degrade)', () => {
  const kp = makeKeyPair()

  it('fetches CRL + trial, verifies signature, and caches the resolved view', async () => {
    const client = new FakeClient() as unknown as LianXiaClient
    const sig = signLicense(kp, { licenseId: 'lic-1', status: 'trial', trialExpiresAt: '2099-01-01T00:00:00Z' })
    ;(client as any).result = { license_id: 'lic-1', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z', license_signature: sig }
    const settings = new StubSettings()
    const view = await refreshLicense(client, settings, { device_id: 'dev-1' }, APP_ID, kp.pubHex)
    expect(view.status).toBe('trial')
    expect(view.verified).toBe(true)
    expect(settings.map.has(LIANXIA_SETTING_LICENSE)).toBe(true)
    expect(settings.map.has(LIANXIA_SETTING_CRL)).toBe(true)
  })

  it('remains offline (none/invalid) when there is no client and no cache', async () => {
    const settings = new StubSettings()
    const view = await refreshLicense(null, settings, { device_id: 'dev-1' }, APP_ID, kp.pubHex)
    expect(view.status).toBe('none')
    expect(settings.map.has(LIANXIA_SETTING_LICENSE)).toBe(false)
  })

  it('keeps the prior cache when a network refresh fails', async () => {
    const client = new FakeClient() as unknown as LianXiaClient
    ;(client as any).result = { license_id: 'lic-1', status: 'active' }
    const settings = new StubSettings()
    settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify({ result: { license_id: 'lic-1', status: 'active' }, verified: true, checked_at: '2020-01-01' }))
    ;(client as any).getCrl = () => Promise.reject(new Error('network down'))
    const view = await refreshLicense(client, settings, { device_id: 'dev-1' }, APP_ID, kp.pubHex)
    expect(view.status).toBe('active')
  })
})

describe('lianxia activation', () => {
  const kp = makeKeyPair()

  it('redeems a key code, verifies offline, and caches an active license', async () => {
    const client = new FakeClient() as unknown as LianXiaClient
    const sig = signLicense(kp, { licenseId: 'lic-paid', status: 'active' })
    ;(client as any).activateRes = { license_id: 'lic-paid', status: 'active', license_signature: sig, message: 'ok' }
    const settings = new StubSettings()
    const view = await activateLicense(client, settings, { device_id: 'dev-1' }, APP_ID, kp.pubHex, 'KEY-123')
    expect(view.status).toBe('active')
    expect(view.allowed).toBe(true)
    expect(settings.map.get(LIANXIA_SETTING_LICENSE)).toContain('lic-paid')
  })

  it('throws when the app is not provisioned', async () => {
    const settings = new StubSettings()
    await expect(activateLicense(null, settings, { device_id: 'dev-1' }, APP_ID, '', 'KEY-1')).rejects.toThrow(/not provisioned/)
  })
})

describe('lianxia core-feature gate (P3-2)', () => {
  const now = new Date('2026-09-02T00:00:00Z')

  function cachedLicenseSettings(over: Partial<LicenseCheckResult>): StubSettings {
    const settings = new StubSettings()
    // A cached, verified license whose status is being forced.
    const cached = {
      result: { license_id: 'lic-g', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z', ...over },
      verified: true,
      checked_at: now.toISOString(),
    }
    settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(cached))
    return settings
  }

  it('returns a reason (blocked) when the license is expired', () => {
    const reason = coreFeatureBlockReason(cachedLicenseSettings({ status: 'trial', trial_expires_at: '2020-01-01T00:00:00Z' }), now)
    expect(reason).toBeTruthy()
  })

  it('returns a reason (blocked) when the license is revoked', () => {
    const settings = cachedLicenseSettings({ status: 'active' })
    settings.set(LIANXIA_SETTING_CRL, JSON.stringify({ app_id: APP_ID, entries: [{ license_id: 'lic-g', revoked_at: now.toISOString() }], generated_at: now.toISOString() }))
    expect(coreFeatureBlockReason(settings, now)).toBeTruthy()
  })

  it('allows (null) when the app is unprovisioned / has no cached license', () => {
    expect(coreFeatureBlockReason(new StubSettings(), now)).toBeNull()
  })

  it('allows (null) active and in-trial licenses', () => {
    expect(coreFeatureBlockReason(cachedLicenseSettings({ status: 'active' }), now)).toBeNull()
    expect(coreFeatureBlockReason(cachedLicenseSettings({ status: 'trial' }), now)).toBeNull()
  })
})