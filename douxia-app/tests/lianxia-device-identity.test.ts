import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'

const warn = vi.fn()
const info = vi.fn()
vi.mock('../src/shared/logger', () => ({
  info: (...args: unknown[]) => info(...args),
  warn: (...args: unknown[]) => warn(...args),
  error: vi.fn(),
  debug: vi.fn(),
  detail: vi.fn(),
  trace: vi.fn(),
  log: vi.fn(),
}))

const getOrCreate = vi.fn()
const deriveFingerprint = vi.fn(() => 'lx1-windows-device-1')
vi.mock('@lianxia/sdk', () => {
  class DeviceIdentity {
    getOrCreate = getOrCreate
    deriveFingerprint = deriveFingerprint
  }
  class LianXiaClient {
    dispose = vi.fn()
  }
  class SessionManager {
    getView = vi.fn(() => null)
  }
  class LicenseManager {}
  class MemoryStorage {}
  return {
    DeviceIdentity,
    LianXiaClient,
    SessionManager,
    LicenseManager,
    MemoryStorage,
    createPlatformKeychainStorage: vi.fn(() => ({ get: vi.fn(), set: vi.fn(), delete: vi.fn() })),
  }
})

import * as sdk from '@lianxia/sdk'
import {
  classifyDeviceIdentityError,
  getDeviceIdentityStatus,
  resetSessionContext,
  type LianXiaIdentity,
} from '../src/main/lianxia/session'

const ID: LianXiaIdentity = {
  enabled: true,
  baseUrl: 'https://fake.example/api/v1',
  appId: 'app-1',
  publicKeyHex: 'ab'.repeat(32),
  appSlug: 'douxia',
}

const WINDOWS_KEYCHAIN_ERROR =
  'Keychain read failed: Unable to find type ' +
  '[Windows.Security.Credentials.PasswordVault,Windows.Security.Credentials,ContentType=WindowsAssembly] 0x80131047'

beforeEach(() => {
  resetSessionContext()
  warn.mockClear()
  info.mockClear()
  getOrCreate.mockReset()
  deriveFingerprint.mockClear()
})

afterEach(() => resetSessionContext())

describe('device-identity failure classification (TODO-047)', () => {
  it('maps keychain errors to a bounded reason without echoing raw text', () => {
    expect(classifyDeviceIdentityError(new Error(WINDOWS_KEYCHAIN_ERROR))).toBe('keychain_unavailable')
    expect(classifyDeviceIdentityError(new Error('native core load failed'))).toBe('sdk_unavailable')
    expect(classifyDeviceIdentityError('Credential store missing')).toBe('keychain_unavailable')
  })

  it('reports app_not_provisioned when identity is missing or disabled', async () => {
    expect(await getDeviceIdentityStatus(null)).toEqual({
      available: false,
      reason: 'app_not_provisioned',
    })
    expect(await getDeviceIdentityStatus({ ...ID, enabled: false })).toEqual({
      available: false,
      reason: 'app_not_provisioned',
    })
  })

  it('reports keychain_unavailable and logs only the bounded reason on Windows keychain failure', async () => {
    getOrCreate.mockRejectedValue(new Error(WINDOWS_KEYCHAIN_ERROR))
    expect(await getDeviceIdentityStatus(ID)).toEqual({
      available: false,
      reason: 'keychain_unavailable',
    })
    const logged = JSON.stringify(warn.mock.calls)
    expect(logged).toContain('keychain_unavailable')
    expect(logged).not.toContain('PasswordVault')
    expect(logged).not.toContain('0x80131047')
    expect(logged).not.toContain('Keychain read failed')
  })

  it('reports sdk_unavailable on other identity errors and none when healthy', async () => {
    getOrCreate.mockRejectedValueOnce(new Error('native core load failed'))
    expect(await getDeviceIdentityStatus(ID)).toEqual({
      available: false,
      reason: 'sdk_unavailable',
    })
    resetSessionContext()
    getOrCreate.mockResolvedValueOnce({ deviceSn: 'device-1', storageKind: 'keychain' })
    expect(await getDeviceIdentityStatus(ID)).toEqual({ available: true, reason: 'none' })
  })

  it('exposes a bounded renderer-safe IPC channel without raw error text', () => {
    const preload = readFileSync(join(__dirname, '../src/preload/index.ts'), 'utf8')
    const ipc = readFileSync(join(__dirname, '../src/main/ipc.ts'), 'utf8')
    expect(preload).toContain(
      "deviceIdentityStatus: () => ipcRenderer.invoke('lianxia:device-identity-status')",
    )
    expect(ipc).toContain("ipcMain.handle('lianxia:device-identity-status'")
    expect(ipc).toContain('return ok(await getDeviceIdentityStatus(cfg))')
    expect(ipc).toMatch(/lianxia:device-identity-status[\s\S]{0,400}?fail\('LIANXIA_ERROR', '设备状态暂不可用'\)/)
  })

  it('classifies a keychain error thrown during SDK context construction', async () => {
    vi.mocked(sdk.createPlatformKeychainStorage).mockImplementationOnce(() => {
      throw new Error(WINDOWS_KEYCHAIN_ERROR)
    })
    expect(await getDeviceIdentityStatus(ID)).toEqual({
      available: false,
      reason: 'keychain_unavailable',
    })
    expect(JSON.stringify(warn.mock.calls)).toContain('keychain_unavailable')
    expect(JSON.stringify(warn.mock.calls)).not.toContain('PasswordVault')
  })
})
