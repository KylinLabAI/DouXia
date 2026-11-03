import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadLianXiaConfig, resolveConfig, LxConfigError } from '../src/main/lianxia/config'
import { getOrCreateDevice, deriveDeviceSn, LIANXIA_SETTING_DEVICE } from '../src/main/lianxia/dispath'
import { createClient } from '../src/main/lianxia/client'

/**
 * LianXia unit coverage — config resolution (SDK loader + baked defaults),
 * device identity, and the client factory. These units are dependency-free /
 * injected so they run in plain vitest without Electron.
 */

const BAKED_PATH = fileURLToPath(new URL('../resources/lianxia.defaults.json', import.meta.url))
const KEY_64 = 'a'.repeat(64)
const UUID_RE = /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i
const KEY_SET_RE = /^[0-9a-f]{64}(,[0-9a-f]{64})*$/i

// Fixtures live in the system temp folder — never inside the repo tree.
let fixtureDir: string | null = null

function fixturePath(name: string): string {
  fixtureDir ??= mkdtempSync(join(tmpdir(), 'douxia-lianxia-config-'))
  return join(fixtureDir, name)
}

function writeFixture(name: string, content: string): string {
  const path = fixturePath(name)
  writeFileSync(path, content, 'utf8')
  return path
}

function jsonFixture(name: string, doc: unknown): string {
  return writeFixture(name, JSON.stringify(doc))
}

afterEach(() => {
  vi.unstubAllEnvs()
  Reflect.deleteProperty(process, 'resourcesPath')
  if (fixtureDir) {
    rmSync(fixtureDir, { recursive: true, force: true })
    fixtureDir = null
  }
})

describe('lianxia config', () => {
  it('ships a baked production identity from the bake script (not hardcoded in source)', () => {
    const baked = JSON.parse(readFileSync(BAKED_PATH, 'utf8')) as Record<string, unknown>
    expect(baked.enabled).toBe(true)
    expect(baked.baseUrl).toBe('https://cs.kylinlab.tech/api/v1')
    expect(String(baked.appId)).toMatch(UUID_RE)
    expect(String(baked.publicKeyHex)).toMatch(KEY_SET_RE)
  })

  it('resolves the baked identity through the SDK loader', () => {
    vi.stubEnv('LIANXIA_DEFAULTS_PATH', BAKED_PATH)
    vi.stubEnv('LIANXIA_DEV_OVERRIDE_PATH', fixturePath('absent-dev.json'))
    const cfg = resolveConfig()
    expect(cfg.baseUrl).toBe('https://cs.kylinlab.tech/api/v1')
    expect(cfg.appId).toMatch(UUID_RE)
    expect(cfg.publicKeyHex).toHaveLength(64)
    expect(cfg.enabled).toBe(true)
    expect(cfg.appSlug).toBe('douxia')
  })

  it('lets the dev override re-point identity in dev builds', () => {
    vi.stubEnv(
      'LIANXIA_DEFAULTS_PATH',
      jsonFixture('baked.json', {
        enabled: true,
        baseUrl: 'https://prod.example/api/v1',
        appId: 'prod-app',
        publicKeyHex: KEY_64,
        githubRepo: 'owner/repo',
        upgradeCachePath: '/tmp/douxia-upgrade-cache.json',
      }),
    )
    vi.stubEnv(
      'LIANXIA_DEV_OVERRIDE_PATH',
      jsonFixture('dev.json', {
        baseUrl: 'http://127.0.0.1:8001/api/v1',
        appId: 'dev-app',
        githubRepo: 'dev-owner/dev-repo',
      }),
    )
    const cfg = loadLianXiaConfig()
    expect(cfg.baseUrl).toBe('http://127.0.0.1:8001/api/v1')
    expect(cfg.appId).toBe('dev-app')
    // The dev file omitted the key → the baked trust set is retained.
    expect(cfg.publicKeyHex).toBe(KEY_64)
    // Extras merge per field: dev wins where it speaks, baked fills the rest.
    expect(cfg.githubRepo).toBe('dev-owner/dev-repo')
    expect(cfg.upgradeCachePath).toBe('/tmp/douxia-upgrade-cache.json')
    expect(cfg.appSlug).toBe('douxia')
  })

  it('honours an explicit dev enabled:false over a baked enabled:true', () => {
    vi.stubEnv(
      'LIANXIA_DEFAULTS_PATH',
      jsonFixture('baked-enabled.json', {
        enabled: true,
        baseUrl: 'https://prod.example/api/v1',
        appId: 'prod-app',
        publicKeyHex: KEY_64,
      }),
    )
    vi.stubEnv('LIANXIA_DEV_OVERRIDE_PATH', jsonFixture('dev-disabled.json', { enabled: false }))
    const cfg = loadLianXiaConfig()
    expect(cfg.enabled).toBe(false)
    expect(cfg.baseUrl).toBe('https://prod.example/api/v1')
  })

  it('ignores the dev override (and env-supplied defaults) once the build is packaged', () => {
    vi.stubEnv('NODE_ENV', 'production')
    // Packaged builds read ONLY <resourcesPath>/resources/lianxia.defaults.json.
    const resourcesRoot = fixturePath('packaged-root')
    mkdirSync(join(resourcesRoot, 'resources'), { recursive: true })
    writeFileSync(
      join(resourcesRoot, 'resources', 'lianxia.defaults.json'),
      JSON.stringify({
        enabled: true,
        baseUrl: 'https://prod.example/api/v1',
        appId: 'prod-app',
        publicKeyHex: KEY_64,
        githubRepo: 'owner/repo',
      }),
      'utf8',
    )
    Object.defineProperty(process, 'resourcesPath', {
      value: resourcesRoot,
      configurable: true,
    })
    // A decoy baked file + a local dev override that must both be rejected.
    vi.stubEnv(
      'LIANXIA_DEFAULTS_PATH',
      jsonFixture('decoy-baked.json', {
        enabled: true,
        baseUrl: 'https://decoy.example/api/v1',
        appId: 'decoy-app',
        publicKeyHex: KEY_64,
      }),
    )
    vi.stubEnv(
      'LIANXIA_DEV_OVERRIDE_PATH',
      jsonFixture('dev-local.json', {
        enabled: false,
        baseUrl: 'http://127.0.0.1:8001/api/v1',
        appId: 'dev-app',
      }),
    )
    const cfg = loadLianXiaConfig()
    expect(cfg.baseUrl).toBe('https://prod.example/api/v1')
    expect(cfg.appId).toBe('prod-app')
    expect(cfg.enabled).toBe(true)
    expect(cfg.githubRepo).toBe('owner/repo')
  })

  it('lets an explicit dev enabled:true turn the integration on', () => {
    vi.stubEnv(
      'LIANXIA_DEFAULTS_PATH',
      jsonFixture('baked-off.json', {
        enabled: false,
        baseUrl: 'https://prod.example/api/v1',
        appId: 'prod-app',
        publicKeyHex: KEY_64,
      }),
    )
    vi.stubEnv('LIANXIA_DEV_OVERRIDE_PATH', jsonFixture('dev-on.json', { enabled: true }))
    const cfg = loadLianXiaConfig()
    expect(cfg.enabled).toBe(true)
    expect(cfg.baseUrl).toBe('https://prod.example/api/v1')
  })

  it('stays inert (no throw) when nothing is configured', () => {
    vi.stubEnv('LIANXIA_DEFAULTS_PATH', fixturePath('absent-baked.json'))
    vi.stubEnv('LIANXIA_DEV_OVERRIDE_PATH', fixturePath('absent-dev2.json'))
    const cfg = resolveConfig()
    expect(cfg).toMatchObject({
      enabled: false,
      baseUrl: '',
      appId: '',
      publicKeyHex: '',
      appSlug: 'douxia',
    })
  })

  it('treats a malformed baked file as absent instead of failing startup', () => {
    vi.stubEnv('LIANXIA_DEFAULTS_PATH', writeFixture('broken.json', '{not-json'))
    vi.stubEnv('LIANXIA_DEV_OVERRIDE_PATH', fixturePath('absent-dev3.json'))
    expect(() => loadLianXiaConfig()).not.toThrow()
    expect(loadLianXiaConfig().appId).toBe('')
  })

  it('fails loudly (LxConfigError) on an invalid baked public key', () => {
    vi.stubEnv(
      'LIANXIA_DEFAULTS_PATH',
      jsonFixture('bad-key.json', {
        enabled: true,
        baseUrl: 'https://prod.example/api/v1',
        appId: 'prod-app',
        publicKeyHex: 'not-hex',
      }),
    )
    vi.stubEnv('LIANXIA_DEV_OVERRIDE_PATH', fixturePath('absent-dev4.json'))
    expect(() => loadLianXiaConfig()).toThrow(LxConfigError)
  })
})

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
