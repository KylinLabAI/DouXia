import { describe, it, expect, vi } from 'vitest'
import {
  getUpgradeSource,
  getCachedUpgrade,
  compareVersions,
  toUpgradeView,
  currentUpgradeView,
  shouldRefresh,
  refreshUpgradeInfo,
  fetchGithubUpgrade,
  LIANXIA_SETTING_UPGRADE_SOURCE,
  LIANXIA_SETTING_UPGRADE_CACHE,
  LIANXIA_SETTING_GITHUB_REPO,
  CACHE_TTL_MS,
  REFRESH_INTERVAL_MS,
} from '../src/main/lianxia/upgrade'
import type { SettingsLike, CachedUpgrade, UpgradeStatusView } from '../src/main/lianxia/upgrade'
import type { UpgradeCheckResult } from '../src/main/lianxia/client'

/**
 * LianXia Phase 4 — pure-unit coverage for the upgrade-check module.
 * upgrade.ts is dependency-injected (settings + client), so these run in plain
 * vitest without Electron and never touch the network.
 */

function inMemorySettings(): SettingsLike & { dump: () => Map<string, string> } {
  const map = new Map<string, string>()
  return {
    get: (key: string) => (map.has(key) ? map.get(key)! : null),
    set: (key: string, value: string) => void map.set(key, value),
    dump: () => map,
  }
}

describe('getUpgradeSource', () => {
  it('defaults to lianxia when unset or invalid', () => {
    expect(getUpgradeSource(inMemorySettings())).toBe('lianxia')
    const s = inMemorySettings()
    s.set(LIANXIA_SETTING_UPGRADE_SOURCE, 'bogus')
    expect(getUpgradeSource(s)).toBe('lianxia')
  })
  it('reads github when configured', () => {
    const s = inMemorySettings()
    s.set(LIANXIA_SETTING_UPGRADE_SOURCE, 'github')
    expect(getUpgradeSource(s)).toBe('github')
  })
})

describe('compareVersions', () => {
  it('orders dotted versions and normalizes missing segments as zero', () => {
    expect(compareVersions('1.2.3', '1.2.3')).toBe(0)
    expect(compareVersions('1.2.4', '1.2.3')).toBeGreaterThan(0)
    expect(compareVersions('1.2', '1.2.3')).toBeLessThan(0)
    expect(compareVersions('2.0', '1.9.9')).toBeGreaterThan(0)
  })
})

describe('toUpgradeView', () => {
  it('returns an empty view for a null result', () => {
    const v = toUpgradeView(null, 'lianxia', null)
    expect(v).toEqual({
      upgradable: false,
      force: false,
      source: 'lianxia',
      latestVersion: null,
      releaseNotes: null,
      downloadUrl: null,
      checkedAt: null,
    })
  })
  it('marks upgradable when the action says so', () => {
    const result: UpgradeCheckResult = {
      action: 'upgrade_available',
      version: 'v2.0.0',
      release_notes: 'new things',
      download_url: 'https://example.com/douxia.exe',
      is_force_upgrade: false,
      source: 'lianxia',
    }
    const v = toUpgradeView(result, 'lianxia', '2026-01-01T00:00:00.000Z')
    expect(v.upgradable).toBe(true)
    expect(v.force).toBe(false)
    expect(v.latestVersion).toBe('2.0.0')
    expect(v.releaseNotes).toBe('new things')
    expect(v.downloadUrl).toBe('https://example.com/douxia.exe')
    expect(v.checkedAt).toBe('2026-01-01T00:00:00.000Z')
  })
  it('forces the upgrade when flagged', () => {
    const result: UpgradeCheckResult = {
      action: 'upgrade_available',
      version: '3.0.0',
      is_force_upgrade: true,
      source: 'lianxia',
    }
    expect(toUpgradeView(result, 'github', 'x').force).toBe(true)
  })
})

describe('currentUpgradeView (offline cache read)', () => {
  it('returns empty when nothing is cached', () => {
    const v = currentUpgradeView(inMemorySettings())
    expect(v.upgradable).toBe(false)
    expect(v.checkedAt).toBeNull()
  })
  it('reconstructs the view from a cached result without network', () => {
    const s = inMemorySettings()
    const cached: CachedUpgrade = {
      result: { action: 'upgrade_available', version: '2.5.0', is_force_upgrade: false, source: 'lianxia' },
      source: 'lianxia',
      checked_at: '2026-01-01T00:00:00.000Z',
    }
    s.set(LIANXIA_SETTING_UPGRADE_CACHE, JSON.stringify(cached))
    const v = currentUpgradeView(s)
    expect(v.upgradable).toBe(true)
    expect(v.latestVersion).toBe('2.5.0')
    expect(v.checkedAt).toBe('2026-01-01T00:00:00.000Z')
  })
  it('ignores a corrupt cache blob and returns empty', () => {
    const s = inMemorySettings()
    s.set(LIANXIA_SETTING_UPGRADE_CACHE, '{not-json')
    expect(currentUpgradeView(s).upgradable).toBe(false)
  })
})

describe('shouldRefresh', () => {
  const base = '2026-01-15T00:00:00.000Z'
  const fresh: CachedUpgrade = {
    result: { action: 'none', is_force_upgrade: false, source: 'lianxia' },
    source: 'lianxia',
    checked_at: '2026-01-14T00:00:00.000Z',
  }
  it('always refreshes on force', () => {
    expect(shouldRefresh(fresh, true, new Date(base))).toBe(true)
  })
  it('refreshes when there is no cache', () => {
    expect(shouldRefresh(null, false, new Date(base))).toBe(true)
  })
  it('trusts a fresh cache within TTL', () => {
    expect(shouldRefresh(fresh, false, new Date(base))).toBe(false)
  })
  it('refreshes when the cache is older than the refresh interval', () => {
    const stale: CachedUpgrade = { ...fresh, checked_at: '2026-01-01T00:00:00.000Z' }
    expect(shouldRefresh(stale, false, new Date(base))).toBe(true)
  })
  it('exposes bounded cache lifetimes', () => {
    expect(CACHE_TTL_MS).toBe(24 * 60 * 60 * 1000)
    expect(REFRESH_INTERVAL_MS).toBe(7 * 24 * 60 * 60 * 1000)
  })
})

describe('fetchGithubUpgrade', () => {
  const older = (data: { status: number; body?: unknown; tag_name?: string }): void => {
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: data.status === 200,
      status: data.status,
      text: () => Promise.resolve(JSON.stringify({ message: 'boom' })),
      json: () => Promise.resolve(data.body ?? { tag_name: data.tag_name }),
    }))
  }
  afterEach(() => vi.unstubAllGlobals())

  it('returns none when the latest release is not newer than current', async () => {
    older({ status: 200, tag_name: 'v1.0.0' })
    const r = await fetchGithubUpgrade('owner/repo', '1.0.0')
    expect(r.action).toBe('none')
  })
  it('returns upgrade_available with release metadata when newer', async () => {
    older({
      status: 200,
      body: {
        tag_name: 'v2.0.0',
        body: 'release notes',
        html_url: 'https://github.com/owner/repo/releases/tag/v2.0.0',
        assets: [{ browser_download_url: 'https://example.com/douxia.dmg', size: 1234 }],
      },
    })
    const r = await fetchGithubUpgrade('owner/repo', '1.0.0')
    expect(r.action).toBe('upgrade_available')
    expect(r.version).toBe('2.0.0')
    expect(r.release_notes).toBe('release notes')
    expect(r.download_url).toBe('https://example.com/douxia.dmg')
  })
  it('throws on a non-2xx response (caller degrades to cache)', async () => {
    older({ status: 404 })
    await expect(fetchGithubUpgrade('owner/repo', '1.0.0')).rejects.toThrow('GitHub API error 404')
  })
  it('requests owner/repo as separate encoded path segments (no %2F collapse)', async () => {
    older({ status: 200, tag_name: 'v1.0.0' })
    await fetchGithubUpgrade('kylinlab/douxia', '1.0.0')
    expect(vi.mocked(fetch).mock.calls[0][0]).toBe(
      'https://api.github.com/repos/kylinlab/douxia/releases/latest',
    )
  })
  it('rejects a repo string without an owner/name split', async () => {
    older({ status: 200 })
    await expect(fetchGithubUpgrade('noowner', '1.0.0')).rejects.toThrow('owner/name')
  })
})

describe('refreshUpgradeInfo', () => {
  it('writes a cached result and returns the view (lianxia source)', async () => {
    const s = inMemorySettings()
    const result: UpgradeCheckResult = {
      action: 'upgrade_available',
      version: '2.0.0',
      is_force_upgrade: false,
      source: 'lianxia',
    }
    const client = { checkUpgrade: vi.fn().mockResolvedValue(result) }
    const view = await refreshUpgradeInfo({
      settings: s,
      client: client as never,
      currentVersion: '1.0.0',
      platform: 'macos',
      source: 'lianxia',
    })
    expect(client.checkUpgrade).toHaveBeenCalledWith('1.0.0', 'macos', 'stable', undefined)
    expect(view.upgradable).toBe(true)
    const cache = JSON.parse(s.get(LIANXIA_SETTING_UPGRADE_CACHE)!) as CachedUpgrade
    expect(cache.source).toBe('lianxia')
    expect(cache.result.action).toBe('upgrade_available')
  })

  it('uses the GitHub source path and caches its result', async () => {
    const s = inMemorySettings()
    s.set(LIANXIA_SETTING_GITHUB_REPO, 'owner/repo')
    const data = { tag_name: 'v1.1.0', body: 'patch', html_url: 'u' }
    vi.stubGlobal('fetch', vi.fn().mockResolvedValue({
      ok: true,
      status: 200,
      text: () => Promise.resolve(''),
      json: () => Promise.resolve(data),
    }))
    try {
      const view = await refreshUpgradeInfo({
        settings: s,
        currentVersion: '1.0.0',
        platform: 'darwin',
        source: 'github',
      })
      expect(view.source).toBe('github')
      expect(view.upgradable).toBe(true)
      const cache = JSON.parse(s.get(LIANXIA_SETTING_UPGRADE_CACHE)!) as CachedUpgrade
      expect(cache.source).toBe('github')
    } finally {
      vi.unstubAllGlobals()
    }
  })

  it('degrades to the offline cache when the source throws', async () => {
    const s = inMemorySettings()
    const cached: CachedUpgrade = {
      result: { action: 'upgrade_available', version: '1.5.0', is_force_upgrade: false, source: 'lianxia' },
      source: 'lianxia',
      checked_at: '2026-01-01T00:00:00.000Z',
    }
    s.set(LIANXIA_SETTING_UPGRADE_CACHE, JSON.stringify(cached))
    const client = { checkUpgrade: vi.fn().mockRejectedValue(new Error('offline')) }
    const view = await refreshUpgradeInfo({
      settings: s,
      client: client as never,
      currentVersion: '1.0.0',
      platform: 'macos',
      source: 'lianxia',
    })
    expect(view.upgradable).toBe(true)
    expect(view.latestVersion).toBe('1.5.0')
  })

  it('requires a provisioned client for the lianxia source', async () => {
    const s = inMemorySettings()
    const view: UpgradeStatusView = await refreshUpgradeInfo({
      settings: s,
      currentVersion: '1.0.0',
      platform: 'macos',
      source: 'lianxia',
    })
    expect(view.upgradable).toBe(false)
    expect(getCachedUpgrade(s)).toBeNull()
  })

  it('serves a fresh cache without hitting the source (upgrade.md local cache)', async () => {
    const s = inMemorySettings()
    const fresh: CachedUpgrade = {
      result: { action: 'upgrade_available', version: '2.0.0', is_force_upgrade: false, source: 'lianxia' },
      source: 'lianxia',
      checked_at: new Date().toISOString(),
    }
    s.set(LIANXIA_SETTING_UPGRADE_CACHE, JSON.stringify(fresh))
    const client = { checkUpgrade: vi.fn() }
    const view = await refreshUpgradeInfo({
      settings: s,
      client: client as never,
      currentVersion: '1.0.0',
      platform: 'macos',
      source: 'lianxia',
    })
    expect(client.checkUpgrade).not.toHaveBeenCalled()
    expect(view.latestVersion).toBe('2.0.0')
  })

  it('bypasses a fresh cache when forced', async () => {
    const s = inMemorySettings()
    const fresh: CachedUpgrade = {
      result: { action: 'none', is_force_upgrade: false, source: 'lianxia' },
      source: 'lianxia',
      checked_at: new Date().toISOString(),
    }
    s.set(LIANXIA_SETTING_UPGRADE_CACHE, JSON.stringify(fresh))
    const client = {
      checkUpgrade: vi.fn().mockResolvedValue({
        action: 'upgrade_available',
        version: '3.0.0',
        is_force_upgrade: false,
        source: 'lianxia',
      }),
    }
    const view = await refreshUpgradeInfo({
      settings: s,
      client: client as never,
      currentVersion: '1.0.0',
      platform: 'macos',
      source: 'lianxia',
      force: true,
    })
    expect(client.checkUpgrade).toHaveBeenCalled()
    expect(view.latestVersion).toBe('3.0.0')
  })
})