import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadLianXiaConfig, resolveConfig, LxConfigError } from '../src/main/lianxia/config'
import {
  osType,
  getSessionContext,
  getCurrentSessionView,
  getClient,
  resetSessionContext,
  selectSecretStorage,
  type LianXiaIdentity,
} from '../src/main/lianxia/session'

/**
 * LianXia unit coverage — config resolution (SDK loader + baked defaults) and
 * the SDK session facade's unprovisioned degrade path. These units are
 * dependency-free / injected so they run in plain vitest without Electron.
 */

const KEY_64 = 'a'.repeat(64)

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
  it('resolves a baked identity through the SDK loader (identity comes from a bake, never the repo file)', () => {
    vi.stubEnv(
      'LIANXIA_DEFAULTS_PATH',
      jsonFixture('baked-prod.json', {
        enabled: true,
        baseUrl: 'https://prod.example/api/v1',
        appId: 'prod-app',
        publicKeyHex: KEY_64,
      }),
    )
    vi.stubEnv('LIANXIA_DEV_OVERRIDE_PATH', fixturePath('absent-dev.json'))
    const cfg = resolveConfig()
    expect(cfg.baseUrl).toBe('https://prod.example/api/v1')
    expect(cfg.appId).toBe('prod-app')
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

describe('lianxia session facade', () => {
  afterEach(() => {
    resetSessionContext()
  })

  it('keeps SDK credentials in memory for E2E and in the OS keychain otherwise', async () => {
    const e2e = selectSecretStorage(true)
    expect(e2e.storageKind).toBe('memory')
    // Behavioural check: an in-memory store round-trips without any OS call.
    expect(await e2e.storage.get('device', 'missing')).toBeNull()
    await e2e.storage.set('device', 'id', 'e2e-value')
    expect(await e2e.storage.get('device', 'id')).toBe('e2e-value')
    // Production keeps the platform store (the SDK only shells out on use, so
    // constructing it here is side-effect free).
    expect(selectSecretStorage(false).storageKind).toBe('keychain')
  })

  it('maps the host platform onto the SDK fingerprint platform token', () => {
    expect(osType('darwin')).toBe('macos')
    expect(osType('win32')).toBe('windows')
    expect(osType('linux')).toBe('linux')
  })

  it('degrades to null instead of throwing when the app is unprovisioned', () => {
    const inert: LianXiaIdentity = { baseUrl: '', appId: '', publicKeyHex: '', appSlug: 'douxia', enabled: false }
    expect(getSessionContext(inert)).toBeNull()
    expect(getClient(inert)).toBeNull()
    expect(getCurrentSessionView()).toBeNull()
  })

  it('never constructs the SDK context when the integration is disabled (gate includes `enabled`)', () => {
    // Configured identity, but the app switch is off: the gate must short-
    // circuit BEFORE any client/device/keychain construction.
    const disabled: LianXiaIdentity = {
      baseUrl: 'https://fake.example/api/v1',
      appId: 'app-lx-1',
      publicKeyHex: 'a',
      appSlug: 'douxia',
      enabled: false,
    }
    expect(getSessionContext(disabled)).toBeNull()
    expect(getClient(disabled)).toBeNull()
  })
})

describe('user-visible copy — no integration brand leak (§6.2 / §6.8)', () => {
  /**
   * Error outcomes surfaced by the account/license forms live in these three
   * main-process modules. The platform's name (联匣 per info.yaml — the code
   * historically misspelled it 恋匣) must never appear in user-visible
   * strings; the integration is presented as neutral 「授权服务」. Comments and
   * identifiers (`LianXia*` types, `[lianxia]` log tags) are developer-facing
   * and exempt, so we scan for the Chinese brand characters only.
   */
  const MAIN_SRC = fileURLToPath(new URL('../src/main/', import.meta.url))
  const USER_VISIBLE_SOURCES = [
    join(MAIN_SRC, 'ipc.ts'),
    join(MAIN_SRC, 'lianxia', 'auth.ts'),
    join(MAIN_SRC, 'lianxia', 'account-login.ts'),
    fileURLToPath(new URL('../src/renderer/src/views/account-copy.ts', import.meta.url)),
  ]

  it('error copy in main-process surfaces carries no 「恋匣 / 联匣」 brand characters', () => {
    for (const file of USER_VISIBLE_SOURCES) {
      const source = readFileSync(file, 'utf8')
      // Strip comments so developer-facing mentions don't trip the guard.
      const code = source
        .replace(/\/\*[\s\S]*?\*\//g, '')
        .replace(/^\s*\/\/.*$/gm, '')
      expect(code, `${file} leaks the integration brand in a user-visible string`).not.toMatch(/恋匣|联匣/)
    }
  })

  it('routes failures through the neutral 「授权服务」 wording', () => {
    const auth = readFileSync(join(MAIN_SRC, 'lianxia', 'auth.ts'), 'utf8')
    const login = readFileSync(join(MAIN_SRC, 'lianxia', 'account-login.ts'), 'utf8')
    expect(auth).toContain('授权服务未启用，无法升级账号。')
    expect(login).toContain('授权服务未启用，无法登录账号。')
  })
})
