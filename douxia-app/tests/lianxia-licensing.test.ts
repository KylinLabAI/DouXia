import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, describe, it, expect, beforeEach, vi } from 'vitest'
import {
  resolveLicenseStatus,
  evaluateLicense,
  currentLicenseView,
  coreFeatureBlockReason,
  licenseGate,
  refreshLicense,
  activateLicense,
  coreFeatureAllowed,
  LIANXIA_SETTING_LICENSE,
  type CachedLicense,
  type LicenseCheckResult,
} from '../src/main/lianxia/licensing'
import type { LianXiaIdentity } from '../src/main/lianxia/session'

/**
 * LianXia Phase 3 — coverage for the SDK-backed licensing facade: status
 * evaluation, the renderer-safe view, the core-feature gate, and the
 * refresh/activate delegation (SDK session mocked; the real core is native).
 */
vi.mock('../src/main/lianxia/session', () => ({
  getDeviceFingerprint: vi.fn(),
  createLicenseManager: vi.fn(),
  getCurrentSessionView: vi.fn(() => null),
}))

import * as session from '../src/main/lianxia/session'

const ID: LianXiaIdentity = {
  baseUrl: 'https://fake.example/api/v1',
  appId: 'app-lx-1',
  publicKeyHex: 'a',
  appSlug: 'douxia',
  enabled: true,
}
const DEVICE = { deviceSn: 'sn-1', fingerprint: 'lx1-macos-sn-1', storageKind: 'keychain' as const }

/** The recorded incident cache (TODO-025): the official term ended 115 ms after it was written. */
const INCIDENT: CachedLicense = {
  result: {
    license_id: 'bee4572c-800b-4b3c-9480-771af6a17fa2',
    status: 'active',
    official_expires_at: '2026-11-05T05:19:38.646308747Z',
    offline_grace: false,
  },
  verified: true,
  checked_at: '2026-11-05T05:19:38.531Z',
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

const mocked = session as unknown as {
  getDeviceFingerprint: ReturnType<typeof vi.fn>
  createLicenseManager: ReturnType<typeof vi.fn>
  getCurrentSessionView: ReturnType<typeof vi.fn>
}

beforeEach(() => {
  vi.clearAllMocks()
  mocked.getDeviceFingerprint.mockResolvedValue(null)
  mocked.createLicenseManager.mockReturnValue(null)
  mocked.getCurrentSessionView.mockReturnValue(null)
})

describe('lianxia status evaluation', () => {
  const now = new Date('2026-09-02T00:00:00Z')
  const realDefaultsPath = process.env.LIANXIA_DEFAULTS_PATH
  let tmpDir: string

  beforeAll(() => {
    // The gate's provisioned-ness must NOT depend on the committed repo file
    // (tests pin fixtures via LIANXIA_DEFAULTS_PATH; the committed value never
    // leaks in) — pin a provisioned
    // fixture explicitly, like the core-feature gate suite below.
    tmpDir = mkdtempSync(join(tmpdir(), 'douxia-status-eval-'))
    writeFileSync(
      join(tmpDir, 'provisioned.json'),
      JSON.stringify({ baseUrl: 'https://fake.example/api/v1', appId: 'app-eval-1', publicKeyHex: 'ab'.repeat(32), enabled: true }),
    )
    process.env.LIANXIA_DEFAULTS_PATH = join(tmpDir, 'provisioned.json')
  })

  afterAll(() => {
    if (realDefaultsPath === undefined) delete process.env.LIANXIA_DEFAULTS_PATH
    else process.env.LIANXIA_DEFAULTS_PATH = realDefaultsPath
    rmSync(tmpDir, { recursive: true, force: true })
  })


  function cached(over: Partial<LicenseCheckResult>): CachedLicense {
    return {
      result: { license_id: 'lic-1', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z', ...over },
      verified: true,
      checked_at: now.toISOString(),
    }
  }

  it('maps the SDK statuses onto the product status', () => {
    expect(resolveLicenseStatus(cached({ status: 'active' }), now)).toBe('active')
    expect(resolveLicenseStatus(cached({ status: 'trial' }), now)).toBe('trial')
    expect(resolveLicenseStatus(cached({ status: 'expired' }), now)).toBe('expired')
    expect(resolveLicenseStatus(cached({ status: 'revoked' }), now)).toBe('revoked')
  })

  it('keeps an activated license active when its official term ended at issuance (TODO-025)', () => {
    // `official_expires_at` is only 115 ms after `checked_at` — the recorded
    // incident. The core keeps this license `active` (allowed: true) and does
    // not persist the expiry, so a later wall-clock read must not expire it.
    const aDayLater = new Date('2026-11-06T05:19:38.531Z')
    expect(resolveLicenseStatus(INCIDENT, aDayLater)).toBe('active')

    const view = evaluateLicense(INCIDENT, aDayLater)
    expect(view.status).toBe('active')
    expect(view.allowed).toBe(true)
    expect(view.reason).toBe('已激活')
  })

  it('still expires an active license whose real term ends after it was cached (fail-closed)', () => {
    const checkedAt = '2026-09-02T00:00:00Z'
    const c = cached({ status: 'active', official_expires_at: '2026-10-02T00:00:00Z' })
    c.checked_at = checkedAt // a real 30-day term
    expect(resolveLicenseStatus(c, new Date('2026-09-03T00:00:00Z'))).toBe('active')
    expect(resolveLicenseStatus(c, new Date('2026-10-03T00:00:00Z'))).toBe('expired')

    const settings = new StubSettings()
    settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(c))
    expect(coreFeatureBlockReason(settings, new Date('2026-10-03T00:00:00Z'))).toBeTruthy()

    const unparseable = cached({ status: 'active', official_expires_at: 'not-a-date' })
    expect(resolveLicenseStatus(unparseable, now)).toBe('expired')
    const current = cached({ status: 'active', official_expires_at: '2099-01-01T00:00:00Z' })
    expect(resolveLicenseStatus(current, now)).toBe('active')
  })

  it('keeps the pre-fix behaviour for a legacy cache without a parseable checked_at', () => {
    const legacy = cached({ status: 'active', official_expires_at: '2026-08-01T00:00:00Z' })
    legacy.checked_at = 'not-a-date'
    expect(resolveLicenseStatus(legacy, now)).toBe('expired')
    expect(evaluateLicense(legacy, now).allowed).toBe(false)
  })

  it('flags an expired trial offline', () => {
    const c = cached({ status: 'trial', trial_expires_at: '2020-01-01T00:00:00Z' })
    expect(resolveLicenseStatus(c, now)).toBe('expired')
    expect(coreFeatureAllowed('expired')).toBe(false)
  })

  it('inverts verified=false to invalid (security: unverifiable ⇒ reject)', () => {
    const c: CachedLicense = { result: cached({}).result, verified: false, checked_at: now.toISOString() }
    expect(resolveLicenseStatus(c, now)).toBe('invalid')
  })

  it('maps the SDK `unknown` status to invalid, never to a usable license', () => {
    expect(resolveLicenseStatus(cached({ status: 'unknown' }), now)).toBe('invalid')
  })

  it('none when nothing is cached', () => {
    expect(resolveLicenseStatus(null, now)).toBe('none')
    expect(currentLicenseView(new StubSettings()).status).toBe('none')
  })

  it('revocation beats everything', () => {
    const view = evaluateLicense(cached({ status: 'revoked' }), now)
    expect(view.status).toBe('revoked')
    expect(view.revoked).toBe(true)
    expect(view.allowed).toBe(false)
  })

  it('exposes remaining days / expiry to the renderer view', () => {
    const view = evaluateLicense(cached({ status: 'trial', remaining_days: 9 }), now)
    expect(view.status).toBe('trial')
    expect(view.allowed).toBe(true)
    expect(view.remainingDays).toBe(9)
    expect(view.trialExpiresAt).toBe('2099-01-01T00:00:00Z')
    expect(view.licenseId).toBe('lic-1')
  })

  it('exposes the official expiry and offline-grace flag to the renderer view (TODO-024)', () => {
    const view = evaluateLicense(
      cached({
        status: 'active',
        official_expires_at: '2027-03-01T00:00:00Z',
        offline_grace: true,
      }),
      now,
    )
    expect(view.officialExpiresAt).toBe('2027-03-01T00:00:00Z')
    expect(view.offlineGrace).toBe(true)

    const plain = evaluateLicense(cached({ status: 'active' }), now)
    expect(plain.officialExpiresAt).toBeNull()
    expect(plain.offlineGrace).toBe(false)
  })

  it('derives remaining days offline when the cache has no count', () => {
    const view = evaluateLicense(cached({ status: 'trial', trial_expires_at: '2026-09-12T00:00:00Z' }), now)
    expect(view.remainingDays).toBe(10)
  })

  it('omits remainingDays in offline grace (§2.1⑧) — a cached count drifts while offline', () => {
    // A grace verdict carries a day count captured days ago; exposing it as a
    // live countdown would drift away from reality. Online keeps the count.
    const online = evaluateLicense(cached({ status: 'trial', remaining_days: 7 }), now)
    expect(online.remainingDays).toBe(7)

    const offline = evaluateLicense(cached({ status: 'trial', remaining_days: 7, offline_grace: true }), now)
    expect(offline.offlineGrace).toBe(true)
    expect(offline.remainingDays).toBeNull()

    const offlineDerived = evaluateLicense(
      cached({ status: 'trial', trial_expires_at: '2026-09-12T00:00:00Z', offline_grace: true }),
      now,
    )
    expect(offlineDerived.remainingDays).toBeNull()
  })
})

describe('lianxia license refresh', () => {
  it('binds every LicenseManager to the signed-in session userId (L27)', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.getCurrentSessionView.mockReturnValue({
      state: 'authenticated',
      isAnonymous: false,
      userId: 'user-7',
    } as never)
    mocked.createLicenseManager.mockReturnValue({
      activate: vi.fn(async () => ({ status: 'active', signatureVerified: true, offlineGrace: false })),
      trialCheck: vi.fn(async () => ({ status: 'active', signatureVerified: true, offlineGrace: false })),
    })
    await refreshLicense(ID, new StubSettings())
    await activateLicense(ID, new StubSettings(), 'KEY-1')
    expect(mocked.createLicenseManager).toHaveBeenNthCalledWith(1, ID, DEVICE.fingerprint, 'user-7')
    expect(mocked.createLicenseManager).toHaveBeenNthCalledWith(2, ID, DEVICE.fingerprint, 'user-7')
  })

  it('passes null userId before any session exists (absent view)', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => ({ status: 'trial', signatureVerified: true, offlineGrace: false })),
    })
    await refreshLicense(ID, new StubSettings())
    expect(mocked.createLicenseManager).toHaveBeenCalledWith(ID, DEVICE.fingerprint, null)
  })

  it('restart regression: a user-bound activated license restores active and non-anonymous (L27)', async () => {
    // Restart simulation: the persisted session (with the same userId) is
    // restored before the license refresh, so the offline restore pipeline must
    // construct its manager WITH the signed-in id — an anonymous-bound manager
    // would come back as an anonymous trial and drop the paid entitlement.
    mocked.getCurrentSessionView.mockReturnValue({
      state: 'authenticated',
      isAnonymous: false,
      userId: 'user-7',
    } as never)
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => Promise.reject(new Error('network down'))),
      restore: vi.fn(async () => true),
      evaluate: vi.fn(async () => ({ allowed: true })),
      getView: vi.fn(() => ({ status: 'active', signatureVerified: true, offlineGrace: false })),
    })
    const settings = new StubSettings()
    const view = await refreshLicense(ID, settings)
    expect(mocked.createLicenseManager).toHaveBeenCalledWith(ID, DEVICE.fingerprint, 'user-7')
    expect(view.status).toBe('active')
    expect(view.allowed).toBe(true)
  })

  it('caches the core-verified trial result (verified = core verdict)', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => ({
        status: 'trial',
        signatureVerified: true,
        offlineGrace: false,
        trialExpiresAt: '2099-01-01T00:00:00Z',
        remainingDays: 365,
      })),
    })
    const settings = new StubSettings()
    const view = await refreshLicense(ID, settings)
    expect(view.status).toBe('trial')
    expect(view.verified).toBe(true)
    expect(settings.map.get(LIANXIA_SETTING_LICENSE)).toContain('"verified":true')
  })

  it('fails closed when the core could not verify the trial signature', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => ({ status: 'trial', signatureVerified: false, offlineGrace: false })),
    })
    const settings = new StubSettings()
    const view = await refreshLicense(ID, settings)
    expect(view.verified).toBe(false)
    expect(view.status).toBe('invalid')
    expect(view.allowed).toBe(false)
  })

  it('does not downgrade a verified active cache to a plain trial', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => ({ status: 'trial', signatureVerified: true, offlineGrace: false })),
    })
    const settings = new StubSettings()
    settings.set(
      LIANXIA_SETTING_LICENSE,
      JSON.stringify({
        result: { license_id: 'lic-1', status: 'active', official_expires_at: '2099-01-01T00:00:00Z' },
        verified: true,
        checked_at: '2020-01-01',
      }),
    )
    const view = await refreshLicense(ID, settings)
    expect(view.status).toBe('active')
    expect(settings.map.get(LIANXIA_SETTING_LICENSE)).toContain('"status":"active"')
  })

  it('does not downgrade an active cache on a trial-only expiry (paid key unknown to the trial check)', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      // A trial check that never learned about the redeemed key: its own trial
      // window ended, so it reports `expired` with no official term.
      trialCheck: vi.fn(async () => ({ status: 'expired', signatureVerified: true, offlineGrace: false })),
    })
    const settings = new StubSettings()
    settings.set(
      LIANXIA_SETTING_LICENSE,
      JSON.stringify({
        result: { license_id: 'lic-1', status: 'active', official_expires_at: '2099-01-01T00:00:00Z' },
        verified: true,
        checked_at: '2020-01-01',
      }),
    )
    expect((await refreshLicense(ID, settings)).status).toBe('active')
  })

  it('keeps the verified active cache when the offline verdict is weaker', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => Promise.reject(new Error('network down'))),
      restore: vi.fn(async () => true),
      evaluate: vi.fn(async () => ({ allowed: true })),
      getView: vi.fn(() => ({ status: 'trial', signatureVerified: true, offlineGrace: true })),
    })
    const settings = new StubSettings()
    settings.set(
      LIANXIA_SETTING_LICENSE,
      JSON.stringify({
        result: { license_id: 'lic-1', status: 'active', official_expires_at: '2099-01-01T00:00:00Z' },
        verified: true,
        checked_at: '2020-01-01',
      }),
    )
    expect((await refreshLicense(ID, settings)).status).toBe('active')
  })

  it('does not cache an unverified expiry verdict over a known-good cache', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => Promise.reject(new Error('network down'))),
      restore: vi.fn(async () => true),
      evaluate: vi.fn(async () => ({ allowed: false, reason: 'license_expired' })),
      getView: vi.fn(() => ({ status: 'expired', signatureVerified: false, offlineGrace: false })),
    })
    const settings = new StubSettings()
    settings.set(
      LIANXIA_SETTING_LICENSE,
      JSON.stringify({
        result: { license_id: 'lic-1', status: 'active', official_expires_at: '2099-01-01T00:00:00Z' },
        verified: true,
        checked_at: '2020-01-01',
      }),
    )
    expect((await refreshLicense(ID, settings)).status).toBe('active')
  })

  it('preserves the known license id when the offline verdict carries none', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => Promise.reject(new Error('network down'))),
      restore: vi.fn(async () => true),
      evaluate: vi.fn(async () => ({ allowed: true })),
      getView: vi.fn(() => ({
        status: 'trial',
        signatureVerified: true,
        offlineGrace: true,
        trialExpiresAt: '2099-01-01T00:00:00Z',
      })),
    })
    const settings = new StubSettings()
    settings.set(
      LIANXIA_SETTING_LICENSE,
      JSON.stringify({
        result: { license_id: 'lic-1', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z' },
        verified: true,
        checked_at: '2020-01-01',
      }),
    )
    const view = await refreshLicense(ID, settings)
    expect(view.status).toBe('trial')
    expect(view.licenseId).toBe('lic-1')
  })

  it('remains offline (none) when unprovisioned and no cache exists', async () => {
    const settings = new StubSettings()
    const view = await refreshLicense(null, settings)
    expect(view.status).toBe('none')
    expect(settings.map.has(LIANXIA_SETTING_LICENSE)).toBe(false)
    expect(mocked.getDeviceFingerprint).not.toHaveBeenCalled()
  })

  it('falls back to the core offline verdict when the network check fails', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => Promise.reject(new Error('network down'))),
      restore: vi.fn(async () => true),
      evaluate: vi.fn(async () => ({ allowed: true })),
      getView: vi.fn(() => ({
        status: 'active',
        signatureVerified: true,
        offlineGrace: true,
        officialExpiresAt: '2099-01-01T00:00:00Z',
      })),
    })
    const settings = new StubSettings()
    const view = await refreshLicense(ID, settings)
    expect(view.status).toBe('active')
    expect(view.verified).toBe(true)
    expect(settings.map.get(LIANXIA_SETTING_LICENSE)).toContain('active')
  })

  it('does not treat an allowed-but-unverified offline verdict as usable', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => Promise.reject(new Error('network down'))),
      restore: vi.fn(async () => true),
      evaluate: vi.fn(async () => ({ allowed: true })),
      getView: vi.fn(() => ({ status: 'active', signatureVerified: false, offlineGrace: true })),
    })
    const settings = new StubSettings()
    expect((await refreshLicense(ID, settings)).status).toBe('none')
  })

  it('propagates a slider escalation instead of swallowing it into the cache', async () => {
    const slider = Object.assign(new Error('slider challenge required'), { name: 'SliderRequiredError' })
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => Promise.reject(slider)),
      restore: vi.fn(async () => true),
      evaluate: vi.fn(async () => ({ allowed: true })),
      getView: vi.fn(() => ({ status: 'active', signatureVerified: true })),
    })
    const settings = new StubSettings()
    await expect(refreshLicense(ID, settings)).rejects.toBe(slider)
    // The escalation must not be mistaken for an offline verdict.
    expect(settings.map.has(LIANXIA_SETTING_LICENSE)).toBe(false)
  })

  it('does not overwrite the activated incident cache with a fresh trial/none (TODO-025)', async () => {
    // Startup refresh is what converted the activated incident license into a
    // trial (or into nothing) and lost it on the next launch. A known-good
    // `active` cache must survive both answers.
    const freshAnswers = [
      {
        status: 'trial',
        signatureVerified: true,
        offlineGrace: false,
        trialExpiresAt: '2026-11-12T00:00:00Z',
        remainingDays: 7,
      },
      { status: 'none', signatureVerified: false, offlineGrace: false },
    ]
    for (const fresh of freshAnswers) {
      mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
      mocked.createLicenseManager.mockReturnValue({ trialCheck: vi.fn(async () => fresh) })
      const settings = new StubSettings()
      settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(INCIDENT))
      const view = await refreshLicense(ID, settings)
      expect(view.status).toBe('active')
      expect(JSON.parse(settings.map.get(LIANXIA_SETTING_LICENSE)!).result.status).toBe('active')
    }
  })

  it('keeps the prior cache when neither the network nor the offline verdict answers', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => Promise.reject(new Error('network down'))),
      restore: vi.fn(async () => false),
      evaluate: vi.fn(async () => ({ allowed: false, reason: 'not_found' })),
      getView: vi.fn(() => ({ status: 'none', signatureVerified: false, offlineGrace: false })),
    })
    const settings = new StubSettings()
    settings.set(
      LIANXIA_SETTING_LICENSE,
      JSON.stringify({ result: { license_id: 'lic-1', status: 'active' }, verified: true, checked_at: '2020-01-01' }),
    )
    const view = await refreshLicense(ID, settings)
    expect(view.status).toBe('active')
  })
})

describe('lianxia activation', () => {
  it('caches the core-verified activated license', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      activate: vi.fn(async () => ({
        status: 'active',
        signatureVerified: true,
        offlineGrace: false,
        officialExpiresAt: '2099-01-01T00:00:00Z',
      })),
    })
    const settings = new StubSettings()
    const view = await activateLicense(ID, settings, 'KEY-123')
    expect(view.status).toBe('active')
    expect(view.allowed).toBe(true)
    expect(settings.map.get(LIANXIA_SETTING_LICENSE)).toContain('active')
  })

  it('throws when the app is not provisioned', async () => {
    const settings = new StubSettings()
    await expect(activateLicense(null, settings, 'KEY-1')).rejects.toThrow(/not provisioned/)
  })

  it('propagates the core rejection so the IPC layer can surface it', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
    mocked.createLicenseManager.mockReturnValue({
      activate: vi.fn(async () => Promise.reject(new Error('invalid key code'))),
    })
    await expect(activateLicense(ID, new StubSettings(), 'BAD')).rejects.toThrow('invalid key code')
  })
})

describe('lianxia core-feature gate (P3-2)', () => {
  const now = new Date('2026-09-02T00:00:00Z')
  const realDefaultsPath = process.env.LIANXIA_DEFAULTS_PATH
  const realE2E = process.env.DOUXIA_E2E
  let tmpDir: string

  function cachedLicenseSettings(over: Partial<LicenseCheckResult>, verified = true): StubSettings {
    const settings = new StubSettings()
    const cached: CachedLicense = {
      result: { license_id: 'lic-g', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z', ...over },
      verified,
      checked_at: now.toISOString(),
    }
    settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(cached))
    return settings
  }

  beforeAll(() => {
    tmpDir = mkdtempSync(join(tmpdir(), 'douxia-gate-'))
    // Dummy 64-hex key: the SDK's loadConfig validates the schema (the gate
    // only checks provisioned-ness, never trusts the key itself here).
    const DUMMY_KEY = 'ab'.repeat(32)
    // Provisioned fixture: the defaults file the vitest cwd walk-up would find
    // anyway, pinned explicitly so the suite does not depend on repo state.
    writeFileSync(
      join(tmpDir, 'provisioned.json'),
      JSON.stringify({ baseUrl: 'https://fake.example/api/v1', appId: 'app-gate-1', publicKeyHex: DUMMY_KEY, enabled: true, appSlug: 'douxia' }),
    )
    // Inert fixture: configured-looking identity, but the app switch is off.
    writeFileSync(
      join(tmpDir, 'inert.json'),
      JSON.stringify({ baseUrl: 'https://fake.example/api/v1', appId: 'app-gate-1', publicKeyHex: DUMMY_KEY, enabled: false, appSlug: 'douxia' }),
    )
    process.env.LIANXIA_DEFAULTS_PATH = join(tmpDir, 'provisioned.json')
    delete process.env.DOUXIA_E2E
  })

  afterAll(() => {
    if (realDefaultsPath === undefined) delete process.env.LIANXIA_DEFAULTS_PATH
    else process.env.LIANXIA_DEFAULTS_PATH = realDefaultsPath
    if (realE2E === undefined) delete process.env.DOUXIA_E2E
    else process.env.DOUXIA_E2E = realE2E
    rmSync(tmpDir, { recursive: true, force: true })
  })

  it('keeps the gate open for the incident activated cache (TODO-025)', () => {
    const settings = new StubSettings()
    settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(INCIDENT))
    expect(coreFeatureBlockReason(settings, new Date('2026-11-06T00:00:00Z'))).toBeNull()
  })

  it('returns a reason (blocked) when the license is expired', () => {
    const reason = coreFeatureBlockReason(
      cachedLicenseSettings({ status: 'trial', trial_expires_at: '2020-01-01T00:00:00Z' }),
      now,
    )
    expect(reason).toBeTruthy()
  })

  it('returns a reason (blocked) when the license is revoked', () => {
    expect(coreFeatureBlockReason(cachedLicenseSettings({ status: 'revoked' }), now)).toBeTruthy()
  })

  it('blocks (fail-closed) when provisioned but no license was ever cached (none)', () => {
    const gate = licenseGate(new StubSettings(), now)
    expect(gate).toEqual({ allowed: false, enforced: true, reason: expect.any(String) })
    expect(coreFeatureBlockReason(new StubSettings(), now)).toBeTruthy()
  })

  it('blocks (fail-closed) when the cached verdict is unverified (invalid)', () => {
    const gate = licenseGate(cachedLicenseSettings({ status: 'trial' }, false), now)
    expect(gate.allowed).toBe(false)
    expect(gate.enforced).toBe(true)
  })

  it('allows (null) active and in-trial licenses', () => {
    expect(coreFeatureBlockReason(cachedLicenseSettings({ status: 'active' }), now)).toBeNull()
    expect(coreFeatureBlockReason(cachedLicenseSettings({ status: 'trial' }), now)).toBeNull()
    const open = licenseGate(cachedLicenseSettings({ status: 'active' }), now)
    expect(open).toEqual({ allowed: true, enforced: true, reason: null })
  })

  it('is fail-open when the integration is unprovisioned (enabled=false), regardless of license state', () => {
    process.env.LIANXIA_DEFAULTS_PATH = join(tmpDir, 'inert.json')
    try {
      expect(licenseGate(new StubSettings(), now)).toEqual({ allowed: true, enforced: false, reason: null })
      expect(coreFeatureBlockReason(cachedLicenseSettings({ status: 'revoked' }), now)).toBeNull()
    } finally {
      process.env.LIANXIA_DEFAULTS_PATH = join(tmpDir, 'provisioned.json')
    }
  })

  it('is fail-open in the automated-test mode (DOUXIA_E2E=1) even when provisioned', () => {
    process.env.DOUXIA_E2E = '1'
    try {
      expect(licenseGate(new StubSettings(), now)).toEqual({ allowed: true, enforced: false, reason: null })
    } finally {
      delete process.env.DOUXIA_E2E
    }
  })
})
