/**
 * lianxia/upgrade.ts — LianXia upgrade check (Phase 4).
 *
 * Implements P4 so the desktop app can offer over-the-air update detection that
 * coexists with the existing `electron-updater` flow (see
 * docs/engineering/module/lianxia-integration.md Phase 4):
 *
 *  - **Dual source**: `lianxia` (`checkUpgrade`, Source A) or `github` (GitHub
 *    Release API, Source C — direct-source refresh that does NOT depend on the
 *    LianXia service being online).
 *  - **Local cache + periodic refresh** (upgrade.md §Local-cache): the last
 *    fetched update info is cached in settings (non-secret). Daily checks
 *    compare against the cache (no network); a periodic refresh (default
 *    weekly) hits the source adapter directly. `force` bypasses the cache.
 *  - **Coexists with electron-updater**: default remains the existing
 *    electron-updater path; LianXia is a switchable upgrade *source* that
 *    returns a renderer-safe view the UI can surface. This module never blocks
 *    startup and never changes the existing packaging/signing flow — it only
 *    *reads* upgrade availability.
 *
 * Security: this module holds no secrets; only the (public) release download
 * URL + notes are cached and returned. No app_secret, ever (D1).
 */
import type { LianXiaClient } from '@lianxia/sdk'
import { info, warn } from '../../shared/logger'

/**
 * Raw upgrade-check response (wire shape of the SDK `checkUpgrade` call).
 * Declared locally because the SDK exposes it only as an inline return type.
 */
export interface UpgradeCheckResult {
  action: string
  version?: string
  release_notes?: string
  download_url?: string
  file_size?: number
  checksum?: string
  is_force_upgrade: boolean
  source?: string
  source_config?: unknown
}

/** Upgrade source setting key (values: 'lianxia' | 'github'). */
export const LIANXIA_SETTING_UPGRADE_SOURCE = 'lianxia_upgrade_source'
/** Cached upgrade info settings key (non-secret — public release metadata). */
export const LIANXIA_SETTING_UPGRADE_CACHE = 'lianxia_upgrade'
/** GitHub owner/repo (Source C) settings key, e.g. 'kylinlab/douxia'. */
export const LIANXIA_SETTING_GITHUB_REPO = 'lianxia_github_repo'

/** Supported upgrade sources. */
export type UpgradeSource = 'lianxia' | 'github'

/** Persisted upgrade cache blob (offline-restorable). */
export interface CachedUpgrade {
  result: UpgradeCheckResult
  source: UpgradeSource
  checked_at: string
}

/** Renderer-safe upgrade status view (no secrets). */
export interface UpgradeStatusView {
  /** Whether a newer version than current is available. */
  upgradable: boolean
  /** Whether the platform forces the upgrade regardless of choice. */
  force: boolean
  source: UpgradeSource
  latestVersion: string | null
  releaseNotes: string | null
  downloadUrl: string | null
  checkedAt: string | null
}

/** Settings accessor injected for testability outside Electron. */
export interface SettingsLike {
  get(key: string): string | null
  set(key: string, value: string): void
}

/** Bounded cache lifetime: a fresh cache is trusted without any network call. */
export const CACHE_TTL_MS = 24 * 60 * 60 * 1000
/** Periodic direct-source refresh cadence (default weekly per upgrade.md). */
export const REFRESH_INTERVAL_MS = 7 * 24 * 60 * 60 * 1000

function parseJson<T>(raw: string | null): T | null {
  if (!raw) return null
  try {
    return JSON.parse(raw) as T
  } catch {
    return null
  }
}

/** Read the configured upgrade source (defaults to 'lianxia'). */
export function getUpgradeSource(settings: SettingsLike): UpgradeSource {
  const raw = settings.get(LIANXIA_SETTING_UPGRADE_SOURCE)
  return raw === 'github' || raw === 'lianxia' ? raw : 'lianxia'
}

/** Read the cached upgrade (may be absent pre-first-check). */
export function getCachedUpgrade(settings: SettingsLike): CachedUpgrade | null {
  return parseJson<CachedUpgrade>(settings.get(LIANXIA_SETTING_UPGRADE_CACHE))
}

/** Compare two dotted numeric versions; >0 if a>b, <0 if a<b, 0 when equal. */
export function compareVersions(a: string, b: string): number {
  const pa = (a || '').split('.').map((s) => parseInt(s, 10) || 0)
  const pb = (b || '').split('.').map((s) => parseInt(s, 10) || 0)
  const len = Math.max(pa.length, pb.length)
  for (let i = 0; i < len; i++) {
    const da = pa[i] ?? 0
    const db = pb[i] ?? 0
    if (da > db) return 1
    if (da < db) return -1
  }
  return 0
}

/** Normalize a (possibly GitHub-asset) version token. */
function normalizeVersion(version: string | undefined): string | null {
  if (!version) return null
  return version.replace(/^v/, '').trim() || null
}

/** Build the renderer-safe view from a raw check result. */
export function toUpgradeView(
  result: UpgradeCheckResult | null,
  source: UpgradeSource,
  checkedAt: string | null,
): UpgradeStatusView {
  if (!result) {
    return { upgradable: false, force: false, source, latestVersion: null, releaseNotes: null, downloadUrl: null, checkedAt }
  }
  const latestVersion = normalizeVersion(result.version)
  return {
    upgradable: result.action === 'upgrade_available' || result.action === 'force_upgrade',
    force: result.is_force_upgrade || result.action === 'force_upgrade',
    source,
    latestVersion,
    releaseNotes: result.release_notes ?? null,
    downloadUrl: result.download_url ?? null,
    checkedAt,
  }
}

/** Offline cache-read for the renderer / startup (no network). */
export function currentUpgradeView(settings: SettingsLike): UpgradeStatusView {
  const cached = getCachedUpgrade(settings)
  return toUpgradeView(cached?.result ?? null, cached?.source ?? getUpgradeSource(settings), cached?.checked_at ?? null)
}

/**
 * Fetch the latest release from the GitHub Release API (Source C) for a repo
 * like `owner/name`. Direct-source refresh — no LianXia online dependency.
 * @throws on network / non-2xx so callers can degrade to cache.
 */
export async function fetchGithubUpgrade(repo: string, currentVersion: string): Promise<UpgradeCheckResult> {
  // Encode owner/repo as separate path segments. Encoding the whole string would
  // turn the '/' into %2F, which GitHub's router does not match (404).
  const [owner, name] = repo.split('/')
  if (!owner || !name) throw new Error('github upgrade source requires a repository of form owner/name')
  const url = `https://api.github.com/repos/${encodeURIComponent(owner)}/${encodeURIComponent(name)}/releases/latest`
  const resp = await fetch(url, {
    headers: { Accept: 'application/vnd.github+json', 'User-Agent': 'douxia' },
  })
  if (!resp.ok) {
    const body = await resp.text()
    throw new Error(`GitHub API error ${resp.status}: ${body}`)
  }
  const data = await resp.json()
  const version = normalizeVersion(data.tag_name)
  if (!version || compareVersions(version, currentVersion) <= 0) {
    return { action: 'none', version: version ?? undefined, is_force_upgrade: false, source: 'github' }
  }
  const asset = Array.isArray(data.assets) && data.assets.length ? data.assets[0] : null
  return {
    action: 'upgrade_available',
    version,
    release_notes: data.body ?? undefined,
    download_url: asset?.browser_download_url ?? data.html_url ?? undefined,
    file_size: asset?.size,
    is_force_upgrade: false,
    source: 'github',
  }
}

/**
 * Determine whether a network refresh is needed. A cache within `CACHE_TTL_MS`
 * is trusted offline; a cache older than `REFRESH_INTERVAL_MS` always refreshes;
 * between the two it refreshes only on `force`.
 */
export function shouldRefresh(cached: CachedUpgrade | null, force: boolean, now: Date = new Date()): boolean {
  if (force) return true
  if (!cached) return true
  const age = now.getTime() - new Date(cached.checked_at).getTime()
  if (age <= CACHE_TTL_MS) return false
  if (age > REFRESH_INTERVAL_MS) return true
  return false
}

/**
 * Refresh the upgrade info from the configured source and cache it. Best-effort:
 * any network failure keeps the previous cache and returns the offline view.
 * @param client may be `null` when using the GitHub source or unprovisioned.
 * @param currentVersion the running app version (from `app.getVersion()`)
 * @param platform platform token the source understands (e.g. 'macos'|'windows'|'linux')
 * @param fingerprint stable device identity for rollout determinism (optional)
 * @param source explicit source override (defaults to the configured one)
 * @param force bypass the freshness gate and always hit the source adapter
 */
export async function refreshUpgradeInfo(options: {
  settings: SettingsLike
  client?: LianXiaClient | null
  currentVersion: string
  platform: string
  fingerprint?: string
  source?: UpgradeSource
  force?: boolean
}): Promise<UpgradeStatusView> {
  const { settings, currentVersion, platform } = options
  const source = options.source ?? getUpgradeSource(settings)
  const cached = getCachedUpgrade(settings)
  // upgrade.md §Local-cache: a fresh cache is trusted offline — no network.
  // Only refresh when forced, when absent, or when the cache is stale.
  if (!options.force && cached && !shouldRefresh(cached, false, new Date())) {
    return toUpgradeView(cached.result, cached.source, cached.checked_at)
  }
  let result: UpgradeCheckResult | null = null
  try {
    if (source === 'github') {
      const repo = settings.get(LIANXIA_SETTING_GITHUB_REPO)
      if (!repo) throw new Error('github upgrade source requires lianxia_github_repo setting')
      result = await fetchGithubUpgrade(repo, currentVersion)
    } else {
      if (!options.client) throw new Error('lianxia upgrade source requires a provisioned client')
      result = await options.client.checkUpgrade(currentVersion, platform, 'stable', options.fingerprint)
    }
  } catch (err: any) {
    warn('lianxia', '[lianxia] upgrade refresh failed (offline cache retained)', {
      source,
      error: err?.message ?? String(err),
    })
    return currentUpgradeView(settings)
  }

  const checkedAt = new Date().toISOString()
  const freshCache: CachedUpgrade = { result, source, checked_at: checkedAt }
  settings.set(LIANXIA_SETTING_UPGRADE_CACHE, JSON.stringify(freshCache))
  info('lianxia', '[lianxia] upgrade refresh', { source, action: result.action, version: result.version })
  return toUpgradeView(result, source, checkedAt)
}