import { describe, it, expect, beforeEach } from 'vitest'
import { resolveConfig, LIANXIA_DEFAULT_BASE_URL, LIANXIA_DEFAULT_APP_ID, LIANXIA_DEFAULT_PUBLIC_KEY } from '../src/main/lianxia/config'
import { getOrCreateDevice, deriveDeviceSn, LIANXIA_SETTING_DEVICE } from '../src/main/lianxia/dispath'
import { createClient } from '../src/main/lianxia/client'

/**
 * LianXia Phase 1 — pure-unit coverage for config resolution, device identity,
 * and the client factory. These units are dependency-free / injected so they
 * run in plain vitest without Electron.
 */

// A simple in-memory settings stub mirroring SettingsLike.
class StubSettings {
  private map = new Map<string, string>()
  get(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  set(key: string, value: string): void {
    this.map.set(key, value)
  }
}

describe('lianxia config resolution', () => {
  it('uses packaged defaults when no settings are persisted', () => {
    const cfg = resolveConfig(new StubSettings())
    expect(cfg.baseUrl).toBe(LIANXIA_DEFAULT_BASE_URL)
    expect(cfg.appId).toBe(LIANXIA_DEFAULT_APP_ID)
    expect(cfg.publicKeyHex).toBe(LIANXIA_DEFAULT_PUBLIC_KEY)
  })

  it('lets persisted settings override packaged defaults', () => {
    const s = new StubSettings()
    s.set('lianxia_base_url', 'https://override.example/api/v1')
    s.set('lianxia_app_id', 'deadbeef-app')
    s.set('lianxia_public_key_hex', 'a'.repeat(64))
    const cfg = resolveConfig(s)
    expect(cfg.baseUrl).toBe('https://override.example/api/v1')
    expect(cfg.appId).toBe('deadbeef-app')
    expect(cfg.publicKeyHex).toBe('a'.repeat(64))
  })
})

describe('lianxia device identity', () => {
  it('derives a stable, deterministic device_sn from a hostname', () => {
    expect(deriveDeviceSn('myhost')).toBe(deriveDeviceSn('myhost'))
    expect(deriveDeviceSn('host-a')).not.toBe(deriveDeviceSn('host-b'))
    expect(deriveDeviceSn('myhost')).toHaveLength(16)
  })

  it('mints and persists a device on first call, then reuses it', () => {
    const s = new StubSettings()
    const first = getOrCreateDevice(s, 'darwin', 'myhost')
    expect(first.device_id).toBeTruthy()
    expect(first.device_sn).toBe(deriveDeviceSn('myhost'))
    expect(first.os_type).toBe('darwin')
    // Persisted under the settings key.
    expect(s.get(LIANXIA_SETTING_DEVICE)).toBe(JSON.stringify(first))
    // Second call returns the SAME identity (stability across restarts).
    const second = getOrCreateDevice(s, 'darwin', 'myhost')
    expect(second).toEqual(first)
  })

  it('recreates identity when the stored blob is malformed', () => {
    const s = new StubSettings()
    s.set(LIANXIA_SETTING_DEVICE, '{not-json')
    const device = getOrCreateDevice(s, 'win32', 'pc')
    expect(device.device_id).toBeTruthy()
    expect(device.os_type).toBe('win32')
  })
})

describe('lianxia client factory', () => {
  it('returns null when the app has not been provisioned (no app_id)', () => {
    const client = createClient({ baseUrl: 'https://x/api/v1', appId: '', publicKeyHex: '' })
    expect(client).toBeNull()
  })

  it('constructs a client once an app_id is configured', () => {
    const client = createClient({ baseUrl: 'https://x/api/v1', appId: 'app-1', publicKeyHex: 'a' })
    expect(client).not.toBeNull()
    expect(client!.getAppId()).toBe('app-1')
  })
})