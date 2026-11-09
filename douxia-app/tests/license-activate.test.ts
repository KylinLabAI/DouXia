/**
 * Handbook §8 regression pin — 激活 + 权限边界 (plan T9).
 *
 * Matrix rows:
 *  - 激活: 新 key → active → **重启保持**；同 key 同设备幂等；跨设备拒绝；
 *    激活后不再跑 trial（trial check 不得降级 paid cache）;
 *  - 权限边界: 已付费账号再激活 → 提示已激活；无设备标识激活 → 拒绝.
 *
 * The core redeems the key (`LicenseManager.activate`) and persists the
 * license; this pin walks the app seam (`activateLicense` → cache → offline
 * restart read) with the SDK session mocked.
 */
import { describe, expect, it, beforeEach, vi } from 'vitest'
import {
  LIANXIA_SETTING_LICENSE,
  activateLicense,
  currentLicenseView,
  refreshLicense,
  type CachedLicense,
} from '../src/main/lianxia/licensing'
import type { LianXiaIdentity } from '../src/main/lianxia/session'

vi.mock('../src/main/lianxia/session', () => ({
  getDeviceFingerprint: vi.fn(),
  createLicenseManager: vi.fn(),
  getCurrentSessionView: vi.fn(() => null),
}))

import * as session from '../src/main/lianxia/session'

const ID: LianXiaIdentity = {
  baseUrl: 'https://fake.example/api/v1',
  appId: 'app-la-1',
  publicKeyHex: 'ab'.repeat(32),
  appSlug: 'douxia',
  enabled: true,
}
const DEVICE = { deviceSn: 'sn-1', fingerprint: 'lx1-macos-sn-1', storageKind: 'keychain' as const }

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

const ACTIVE_VIEW = {
  status: 'active',
  signatureVerified: true,
  offlineGrace: false,
  officialExpiresAt: '2099-01-01T00:00:00Z',
}

function activeSettings(): StubSettings {
  const settings = new StubSettings()
  const cached: CachedLicense = {
    result: { license_id: 'lic-paid', status: 'active', official_expires_at: '2099-01-01T00:00:00Z' },
    verified: true,
    checked_at: new Date().toISOString(),
  }
  settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(cached))
  return settings
}

beforeEach(() => {
  vi.clearAllMocks()
  mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
  mocked.getCurrentSessionView.mockReturnValue(null)
})

describe('activation lifecycle (handbook §8 激活)', () => {
  it('new key → active, persisted; the restart keeps it without network', async () => {
    mocked.createLicenseManager.mockReturnValue({ activate: vi.fn(async () => ACTIVE_VIEW) })
    const settings = new StubSettings()
    const view = await activateLicense(ID, settings, 'KEY-OK-1')
    expect(view.status).toBe('active')
    expect(view.allowed).toBe(true)

    // Restart: the offline read serves the persisted active license.
    const restarted = currentLicenseView(settings)
    expect(restarted.status).toBe('active')
    expect(restarted.allowed).toBe(true)
    expect(mocked.createLicenseManager).toHaveBeenCalledTimes(1) // restart read is offline
  })

  it('same key on the same device is idempotent — re-activation stays active', async () => {
    // The core re-redeems the same key: the verdict is active again, the cache
    // is rewritten with the same state and never degrades.
    mocked.createLicenseManager.mockReturnValue({ activate: vi.fn(async () => ACTIVE_VIEW) })
    const settings = await (async () => {
      const s = new StubSettings()
      await activateLicense(ID, s, 'KEY-OK-1')
      return s
    })()
    const second = await activateLicense(ID, settings, 'KEY-OK-1')
    expect(second.status).toBe('active')
    expect(second.allowed).toBe(true)
    expect(JSON.parse(settings.map.get(LIANXIA_SETTING_LICENSE)!).result.status).toBe('active')
  })

  it('cross-device key is rejected — the error surfaces and the cache is untouched', async () => {
    mocked.createLicenseManager.mockReturnValue({
      activate: vi.fn(async () => Promise.reject(new Error('license key is bound to another device'))),
    })
    const settings = activeSettings()
    await expect(activateLicense(ID, settings, 'KEY-OTHER-DEVICE')).rejects.toThrow(/another device/)
    // The failed redemption must not have rewritten the paid cache.
    expect(JSON.parse(settings.map.get(LIANXIA_SETTING_LICENSE)!).result.status).toBe('active')
  })

  it('after activation a plain trial check never downgrades the paid cache (激活后不再跑 trial)', async () => {
    // Startup after activation: the anonymous trial check knows nothing about
    // the redeemed key and answers trial/none — the paid license must survive.
    mocked.createLicenseManager.mockReturnValue({
      trialCheck: vi.fn(async () => ({ status: 'trial', signatureVerified: true, offlineGrace: false })),
    })
    const settings = activeSettings()
    const view = await refreshLicense(ID, settings)
    expect(view.status).toBe('active')
    expect(view.allowed).toBe(true)
    expect(JSON.parse(settings.map.get(LIANXIA_SETTING_LICENSE)!).result.status).toBe('active')
  })
})

describe('activation permission boundary (handbook §8 权限边界)', () => {
  it('already-paid re-activation: the server hint propagates to the UI layer, cache stays active', async () => {
    mocked.createLicenseManager.mockReturnValue({
      activate: vi.fn(async () => Promise.reject(new Error('license key already activated'))),
    })
    const settings = activeSettings()
    await expect(activateLicense(ID, settings, 'KEY-OK-1')).rejects.toThrow(/already activated/)
    expect(JSON.parse(settings.map.get(LIANXIA_SETTING_LICENSE)!).result.status).toBe('active')
  })

  it('no device identity → activation is rejected before any network call', async () => {
    mocked.getDeviceFingerprint.mockResolvedValue(null)
    await expect(activateLicense(ID, new StubSettings(), 'KEY-1')).rejects.toThrow(/device identity unavailable/)
    expect(mocked.createLicenseManager).not.toHaveBeenCalled()
  })

  it('unprovisioned app → activation is rejected with the provisioning reason', async () => {
    await expect(activateLicense(null, new StubSettings(), 'KEY-1')).rejects.toThrow(/not provisioned/)
    expect(mocked.getDeviceFingerprint).not.toHaveBeenCalled()
  })
})
