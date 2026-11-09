/**
 * Handbook §8 regression pin — 试用许可 + 启动失败 (plan T9).
 *
 * Matrix rows:
 *  - 试用许可: 启动即检出 → 离线验签通过 → 持久化 → 重启保持;
 *  - 启动失败: 断网启动不阻塞 UI、不弹窗；下次启动重试；离线显示 grace.
 *
 * Narrative form: each test walks the startup pipeline (`refreshLicense` →
 * cache → `currentLicenseView`) the way ipc.ts `lianxia:license-status` and
 * the startup refresh do, with the SDK session mocked (the real core is
 * native). Complements `lianxia-licensing.test.ts` (unit matrix) by pinning
 * the §8 lifecycle in one place.
 */
import { describe, expect, it, beforeEach, vi } from 'vitest'
import {
  LIANXIA_SETTING_LICENSE,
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
  appId: 'app-ls-1',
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

/** Manager stub wired per test: trialCheck (online) + restore/evaluate/getView (offline). */
function managerStub(over: {
  trialCheck?: () => Promise<unknown>
  restore?: () => Promise<boolean>
  evaluate?: () => Promise<{ allowed: boolean; reason?: string }>
  getView?: () => unknown
}) {
  return {
    trialCheck: vi.fn(over.trialCheck ?? (async () => Promise.reject(new Error('unused')))),
    restore: vi.fn(over.restore ?? (async () => false)),
    evaluate: vi.fn(over.evaluate ?? (async () => ({ allowed: false, reason: 'not_found' }))),
    getView: vi.fn(over.getView ?? ((): unknown => null)),
  }
}

beforeEach(() => {
  vi.clearAllMocks()
  mocked.getDeviceFingerprint.mockResolvedValue(DEVICE)
  mocked.getCurrentSessionView.mockReturnValue(null)
})

describe('trial license lifecycle (handbook §8 试用许可)', () => {
  it('startup detects the anonymous trial, persists it (verified), and reports it', async () => {
    mocked.createLicenseManager.mockReturnValue(
      managerStub({
        trialCheck: async () => ({
          status: 'trial',
          signatureVerified: true,
          offlineGrace: false,
          trialExpiresAt: '2099-01-01T00:00:00Z',
          remainingDays: 7,
        }),
      }),
    )
    const settings = new StubSettings()
    const view = await refreshLicense(ID, settings)
    expect(view.status).toBe('trial')
    expect(view.allowed).toBe(true)
    expect(view.verified).toBe(true) // offline-verifiable verdict (core Ed25519)
    const cached = JSON.parse(settings.map.get(LIANXIA_SETTING_LICENSE)!) as CachedLicense
    expect(cached.result.status).toBe('trial')
    expect(cached.verified).toBe(true)
  })

  it('restart keeps the persisted trial — offline read needs no network', async () => {
    // A cache persisted by a previous launch is enough for later startups.
    const settings = new StubSettings()
    settings.set(
      LIANXIA_SETTING_LICENSE,
      JSON.stringify({
        result: { license_id: 'lic-1', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z', remaining_days: 5 },
        verified: true,
        checked_at: new Date().toISOString(),
      }),
    )
    const view = currentLicenseView(settings) // the read ipc.ts serves at startup
    expect(view.status).toBe('trial')
    expect(view.allowed).toBe(true)
    expect(view.remainingDays).not.toBeNull()
    // No manager was ever constructed: the restart path is purely offline.
    expect(mocked.createLicenseManager).not.toHaveBeenCalled()
  })

  it('startup failure: the core offline verdict (grace) is persisted and shown as grace', async () => {
    mocked.createLicenseManager.mockReturnValue(
      managerStub({
        trialCheck: async () => Promise.reject(new Error('network down')),
        restore: async () => true,
        evaluate: async () => ({ allowed: true }),
        getView: () => ({
          status: 'trial',
          signatureVerified: true,
          offlineGrace: true,
          trialExpiresAt: '2099-01-01T00:00:00Z',
          remainingDays: 7,
        }),
      }),
    )
    const settings = new StubSettings()
    const view = await refreshLicense(ID, settings)
    expect(view.status).toBe('trial')
    expect(view.offlineGrace).toBe(true)
    expect(view.verified).toBe(true)
    // §2.1⑧ (T7): a drifting day count is omitted in offline grace — the UI
    // falls back to the stable term date instead of a number that lies.
    expect(view.remainingDays).toBeNull()
    expect(JSON.parse(settings.map.get(LIANXIA_SETTING_LICENSE)!).result.offline_grace).toBe(true)
  })

  it('startup failure with no verdict keeps the previous cache and stays usable', async () => {
    mocked.createLicenseManager.mockReturnValue(
      managerStub({
        trialCheck: async () => Promise.reject(new Error('network down')),
        restore: async () => false,
      }),
    )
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
    expect(view.status).toBe('trial') // previous cache retained, no throw
    expect(view.allowed).toBe(true)
  })

  it('an expired persisted trial is judged expired on the later restart (fail-closed)', async () => {
    const settings = new StubSettings()
    settings.set(
      LIANXIA_SETTING_LICENSE,
      JSON.stringify({
        result: { license_id: 'lic-1', status: 'trial', trial_expires_at: '2020-01-01T00:00:00Z' },
        verified: true,
        checked_at: '2020-01-01',
      }),
    )
    const view = currentLicenseView(settings)
    expect(view.status).toBe('expired')
    expect(view.allowed).toBe(false)
    expect(view.reason).toBe('试用已过期，请兑换正式许可')
  })

  it('an unverified cache can never pass the restart read (fail-closed)', async () => {
    const settings = new StubSettings()
    settings.set(
      LIANXIA_SETTING_LICENSE,
      JSON.stringify({
        result: { license_id: 'lic-1', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z' },
        verified: false,
        checked_at: new Date().toISOString(),
      }),
    )
    expect(currentLicenseView(settings).status).toBe('invalid')
    expect(currentLicenseView(settings).allowed).toBe(false)
  })
})
