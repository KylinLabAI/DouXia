/**
 * LianXia upgrade — the thin App-side adapter over the SDK's upgrade module
 * (plan Phase D, decision D1), offline.
 *
 * The SDK owns the orchestration (weekly file cache, GitHub redirect/fallback,
 * normalization, download). What DouXia still owns and these tests pin:
 *   - UpgradeConfig assembly: `<userData>` default cache path (electron-host
 *     seam), `channel: 'stable'`, `githubRepo` passthrough from the config
 *     extras;
 *   - delegation of the check and the download to the SDK client;
 *   - the inert-integration degrade (`null` / `{ ok: false }` when
 *     unprovisioned);
 *   - the weekly cache still being effective through the SDK path (a fresh
 *     cache file answers without any client/network hit).
 *
 * The SDK module is mocked for the assembly assertions (the adapter must pass
 * exactly this config) and REAL for the cache-behaviour test (the SDK reads
 * and writes the cache file itself).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import { mkdirSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { tmpdir } from 'node:os'
import {
  buildUpgradeConfig,
  checkForUpdate,
  downloadUpdate,
  defaultUpgradeCachePath,
  upgradePlatform,
} from '../src/main/lianxia/upgrade'
import type { LianXiaConfig } from '../src/main/lianxia/config'

const { checkUpgradeMock, sdkCheckForUpdateMock, sdkDownloadUpdateMock, clientMock, realSdk, userDataDir, sessionUp } =
  vi.hoisted(() => {
    const checkUpgradeMock = vi.fn()
    const sdkCheckForUpdateMock = vi.fn()
    const sdkDownloadUpdateMock = vi.fn()
    return {
      checkUpgradeMock,
      sdkCheckForUpdateMock,
      sdkDownloadUpdateMock,
      clientMock: {
        checkUpgrade: checkUpgradeMock,
        notifyUpdateAvailable: vi.fn(),
        downloadUpdate: sdkDownloadUpdateMock,
      },
      // The REAL SDK check (captured before the mock) — the weekly cache now
      // lives inside the SDK, so the cache tests drive it directly.
      realSdk: {
        checkForUpdate: {
          current: null as null | typeof import('@lianxia/sdk').checkForUpdate,
        },
      },
      userDataDir: { current: '' },
      sessionUp: { current: true },
    }
  })

// The SDK orchestration is the unit under delegation — mock its entry points.
vi.mock('@lianxia/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lianxia/sdk')>()
  realSdk.checkForUpdate.current = actual.checkForUpdate
  return {
    ...actual,
    checkForUpdate: (...args: unknown[]) => sdkCheckForUpdateMock(...args),
    downloadUpdate: (...args: unknown[]) => sdkDownloadUpdateMock(...args),
  }
})
vi.mock('../src/main/lianxia/session', () => ({
  getSessionContext: () => (sessionUp.current ? { client: clientMock } : null),
}))
// The default cache path comes from the electron host seam (`require('electron')`
// is unmockable in vitest, the ESM seam is).
vi.mock('../src/main/lianxia/electron-host', () => ({
  electronUserDataDir: () => userDataDir.current,
}))

const CACHE_DIR = join(tmpdir(), 'DouXia', 'tests-out', 'lianxia-upgrade')

function makeCfg(overrides: Partial<LianXiaConfig> = {}): LianXiaConfig {
  return {
    enabled: true,
    appSlug: 'douxia',
    baseUrl: 'https://cs.kylinlab.tech/api/v1',
    appId: '98c0ea61-1950-41be-a677-95cd02b3e590',
    publicKeyHex: '704f7c0c85e02f64a67b93acc5440647a2c049d0d53628c9ff4fbe77314aaf75',
    upgradeCachePath: join(CACHE_DIR, 'upgrade-cache.json'),
    githubRepo: '',
    ...overrides,
  }
}

describe('upgradePlatform — asset-matching vocabulary', () => {
  it('uses the release-asset slugs, not the device-registration osType', () => {
    const platform = upgradePlatform()
    // Release-asset vocabulary: <build-platform>-<arch>.
    expect(platform).toMatch(/^(darwin|windows|linux)-(x64|arm64)$/)
    // The regression this guards: `macos` matches no asset name.
    expect(platform).not.toBe('macos')
  })

  it('matches release assets shaped like the pipeline packages them', () => {
    const assets = [
      'douxia-v1.0.3-darwin-arm64.dmg',
      'douxia-v1.0.3-darwin-x64.dmg',
      'douxia-v1.0.3-windows-x64.exe',
    ]
    // The SDK matches by `asset.name.toLowerCase().includes(platform)`.
    const platform = upgradePlatform().toLowerCase()
    expect(assets.some((a) => a.toLowerCase().includes(platform))).toBe(true)
  })
})

describe('LianXia upgrade adapter (Phase D, D1)', () => {
  beforeEach(() => {
    rmSync(CACHE_DIR, { recursive: true, force: true })
    mkdirSync(CACHE_DIR, { recursive: true })
    checkUpgradeMock.mockReset()
    sdkCheckForUpdateMock.mockReset()
    sdkDownloadUpdateMock.mockReset()
    sessionUp.current = true
    userDataDir.current = ''
  })
  afterEach(() => {
    rmSync(CACHE_DIR, { recursive: true, force: true })
  })

  describe('buildUpgradeConfig — UpgradeConfig assembly', () => {
    it('defaults the cache path to <userData>/lianxia-upgrade-cache-v2.json', () => {
      userDataDir.current = CACHE_DIR
      const cfg = buildUpgradeConfig(makeCfg({ upgradeCachePath: '' }))
      // -v2: the legacy (pre-SDK, settings-backed) cache must not be served
      // verbatim by the SDK's shape-loose cache validator.
      expect(cfg.cachePath).toBe(join(CACHE_DIR, 'lianxia-upgrade-cache-v2.json'))
      expect(cfg.cachePath).not.toBe(join(CACHE_DIR, 'lianxia-upgrade-cache.json'))
      expect(cfg.channel).toBe('stable')
      expect(cfg.githubRepo).toBeUndefined()
    })

    it('honours an explicit cache path and passes githubRepo through', () => {
      const cfg = buildUpgradeConfig(
        makeCfg({ upgradeCachePath: join(CACHE_DIR, 'explicit.json'), githubRepo: 'KylinLab/DouXia' }),
      )
      expect(cfg).toEqual({
        cachePath: join(CACHE_DIR, 'explicit.json'),
        channel: 'stable',
        githubRepo: 'KylinLab/DouXia',
      })
    })

    it('yields no cache path outside Electron (no userData)', () => {
      userDataDir.current = ''
      const cfg = buildUpgradeConfig(makeCfg({ upgradeCachePath: '' }))
      expect(cfg.cachePath).toBeUndefined()
      expect(defaultUpgradeCachePath()).toBeUndefined()
    })
  })

  describe('checkForUpdate — SDK delegation', () => {
    it('passes the assembled UpgradeConfig and returns the normalized result', async () => {
      const normalized = {
        action: 'optional' as const,
        version: '1.1.0',
        releaseNotes: 'notes',
        isForceUpgrade: false,
        downloadUrl: 'https://x.example/app-1.1.0.dmg',
        checksum: undefined,
        source: 'lianxia' as const,
      }
      sdkCheckForUpdateMock.mockResolvedValue(normalized)
      const cfg = makeCfg({ githubRepo: 'KylinLab/DouXia' })

      const result = await checkForUpdate(cfg, '1.0.0', 'darwin-arm64')

      expect(result).toEqual(normalized)
      expect(sdkCheckForUpdateMock).toHaveBeenCalledTimes(1)
      const [client, version, platform, upgradeCfg] = sdkCheckForUpdateMock.mock.calls[0]!
      expect(client).toBe(clientMock)
      expect(version).toBe('1.0.0')
      expect(platform).toBe('darwin-arm64')
      expect(upgradeCfg).toEqual({
        cachePath: cfg.upgradeCachePath,
        channel: 'stable',
        githubRepo: 'KylinLab/DouXia',
      })
      // The adapter no longer talks to the raw client check itself.
      expect(checkUpgradeMock).not.toHaveBeenCalled()
    })

    it('degrades to null when the integration is inert (no SDK context)', async () => {
      sessionUp.current = false
      expect(await checkForUpdate(makeCfg(), '1.0.0', 'darwin-arm64')).toBeNull()
      expect(sdkCheckForUpdateMock).not.toHaveBeenCalled()
    })
  })

  describe('downloadUpdate — SDK delegation', () => {
    it('streams through the SDK client with the per-call progress hook', async () => {
      const onProgress = vi.fn()
      const result = {
        action: 'optional' as const,
        version: '1.1.0',
        isForceUpgrade: false,
        downloadUrl: 'https://x.example/app-1.1.0.dmg',
        source: 'lianxia' as const,
      }
      const dest = join(CACHE_DIR, 'app-1.1.0.dmg')
      const outcome = { ok: true as const, path: dest }
      sdkDownloadUpdateMock.mockResolvedValue(outcome)

      const res = await downloadUpdate(makeCfg(), result, dest, onProgress)

      expect(res).toEqual(outcome)
      expect(sdkDownloadUpdateMock).toHaveBeenCalledTimes(1)
      const [client, sentResult, sentDest, progress] = sdkDownloadUpdateMock.mock.calls[0]!
      expect(client).toBe(clientMock)
      expect(sentResult).toEqual(result)
      expect(sentDest).toBe(dest)
      expect(progress).toBe(onProgress)
    })

    it('reports a failure outcome instead of throwing when unprovisioned', async () => {
      sessionUp.current = false
      const res = await downloadUpdate(makeCfg(), { action: 'optional', isForceUpgrade: false, source: 'lianxia' }, join(CACHE_DIR, 'x.dmg'))
      expect(res.ok).toBe(false)
      expect(sdkDownloadUpdateMock).not.toHaveBeenCalled()
    })
  })

  describe('weekly cache — still effective through the SDK path (real SDK + real client)', () => {
    it('answers a fresh cache without any network hit and fires update-available', async () => {
      // The REAL SDK check with a REAL client (a mock client has no native
      // handle, so the core FFI cannot run — FaXia carries the same known
      // limitation). A cache entry within the week is served verbatim — the
      // never-released 9.9.9 version proves it came from the cache, and the
      // `optional` outcome also fires the SDK's update-available event.
      const cached = {
        result: {
          action: 'optional',
          version: '9.9.9',
          isForceUpgrade: false,
          source: 'lianxia',
        },
        cachedAt: Date.now(),
      }
      const cachePath = join(CACHE_DIR, 'upgrade-cache.json')
      writeFileSync(cachePath, JSON.stringify(cached))

      const { LianXiaClient } = await import('@lianxia/sdk')
      const client = new LianXiaClient({
        baseUrl: 'https://cs.kylinlab.tech/api/v1',
        appId: '98c0ea61-1950-41be-a677-95cd02b3e590',
        appSlug: 'douxia',
        dataDir: CACHE_DIR,
      })
      let event: unknown = null
      client.onUpdateAvailable((r) => {
        event = r
      })
      try {
        const result = await realSdk.checkForUpdate.current?.(
          client,
          '1.0.0',
          'darwin-arm64',
          buildUpgradeConfig(makeCfg()),
        )
        expect(result).toEqual(cached.result)
        expect(event).toEqual(cached.result)
      } finally {
        client.dispose()
      }
    })
  })
})
