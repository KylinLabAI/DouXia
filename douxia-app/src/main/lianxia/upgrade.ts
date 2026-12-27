/**
 * lianxia/upgrade.ts — thin DouXia adapter over the SDK's upgrade module.
 *
 * The SDK owns the whole lifecycle up to "ready to install": the weekly file
 * cache (an available update is kept a week, `no_update` an hour), the LianXia
 * main path, GitHub-redirect consumption + network fallback, result
 * normalization, the update-available event, and the https-only download with
 * a sha256 checksum gate. This module only:
 *   1. assembles the SDK's `UpgradeConfig` from DouXia's config extras
 *      (`cachePath` default `<userData>/lianxia-upgrade-cache-v2.json` — the
 *      `-v2` suffix orphans the pre-SDK settings-backed cache instead of
 *      trusting it; `channel` is pinned to `'stable'`; `githubRepo` passes
 *      through as the fallback source), and
 *   2. delegates the check to `checkForUpdate` and the download to
 *      `client.downloadUpdate`.
 *
 * Decision D1 (lianxia-integration-plan.md Phase D): the SDK orchestration is
 * the single update source and `electron-updater` is retired (it had no
 * runtime imports). Install + restart stay App-layer (Phase E IPC wiring).
 *
 * Security: this module holds no secrets; the SDK cache stores public release
 * metadata only. No app_secret, ever.
 */
import { join } from 'node:path'
import {
  checkForUpdate as sdkCheckForUpdate,
  compareVersions,
  downloadUpdate as sdkDownloadUpdate,
  type DownloadProgress,
  type DownloadUpdateOutcome,
  type NormalizedUpgradeResult,
  type UpgradeConfig,
} from '@lianxia/sdk'
import { electronUserDataDir } from './electron-host'
import { getSessionContext } from './session'
import type { LianXiaConfig } from './config'

export type {
  DownloadProgress,
  DownloadUpdateOutcome,
  NormalizedUpgradeResult,
  UpgradeConfig,
}

/**
 * Default weekly-cache location: `<userData>/lianxia-upgrade-cache-v2.json`.
 * The `-v2` suffix is a migration guard: the pre-SDK build cached the RAW
 * check result in app settings (snake_case fields) and the SDK's cache
 * validator only checks `action` + `cachedAt` — a fresh legacy blob would be
 * served verbatim for up to a week with `downloadUrl` missing. Outside
 * Electron (unit tests, CLI) the SDK simply runs without a cache.
 */
export function defaultUpgradeCachePath(): string | undefined {
  const userData = electronUserDataDir()
  return userData ? join(userData, 'lianxia-upgrade-cache-v2.json') : undefined
}

/** Assemble the SDK `UpgradeConfig` from DouXia's config extras. */
export function buildUpgradeConfig(cfg: LianXiaConfig): UpgradeConfig {
  return {
    cachePath: cfg.upgradeCachePath || defaultUpgradeCachePath(),
    channel: 'stable',
    githubRepo: cfg.githubRepo || undefined,
  }
}

/**
 * Platform vocabulary for upgrade ASSET matching:
 * `<build-platform>-<arch>` — the same slugs the release pipeline names its
 * packages with (e.g. `darwin-x64`, `darwin-arm64`, `windows-x64`). The SDK
 * matches a release asset by
 * `asset.name.toLowerCase().includes(platform.toLowerCase())`, so the check's
 * platform argument must be this asset vocabulary — NOT the
 * device-registration `osType()` (`macos`/`windows`/`linux`), which appears in
 * no asset name and leaves the update notice without a Download button.
 * `process.platform`'s `win32` maps to the asset vocabulary `windows`.
 */
export function upgradePlatform(): string {
  const platform = process.platform === 'win32' ? 'windows' : process.platform
  return `${platform}-${process.arch}`
}

/** Extra knobs for a check — `force` is the manual-check semantic (L55). */
export interface CheckForUpdateOptions {
  /**
   * Manual check (About page button). The SDK surface pinned at v0.1.15 has no
   * force flag on `checkForUpdate`; its cache is keyed on `cachePath`, and
   * `UpgradeConfig.cachePath` omitted = no cache. So force = run the check
   * WITHOUT the weekly file cache: the user explicitly asked, the answer must
   * be fresh, never a cached `no_update` from the last hour.
   */
  force?: boolean
}

/**
 * Check for updates through the SDK orchestration (weekly cache → LianXia
 * main path → GitHub redirect → network fallback). Returns the normalized
 * result, or `null` when the integration is inert (unprovisioned / SDK
 * context unavailable), the caller asked for `force` and the server has
 * nothing newer (downgrade guard), or the server only offers a version that
 * is not newer than the running one — a stale mirror must never advertise a
 * DOWNGRADE as "新版本" (the pre-guard bug). Network failures carry the real
 * cause and are caught by the IPC layer.
 */
export async function checkForUpdate(
  cfg: LianXiaConfig,
  currentVersion: string,
  platform: string,
  options: CheckForUpdateOptions = {},
): Promise<NormalizedUpgradeResult | null> {
  const ctx = getSessionContext(cfg)
  if (!ctx) return null
  const config: UpgradeConfig = options.force
    ? { ...buildUpgradeConfig(cfg), cachePath: undefined }
    : buildUpgradeConfig(cfg)
  const result = await sdkCheckForUpdate(ctx.client, currentVersion, platform, config)
  // Downgrade guard (L55): a result that is not actually newer never leaves
  // this module — the renderer cannot be trusted to compare versions itself.
  // EXCEPTION: a server-mandated forced upgrade (isForceUpgrade) passes — the
  // SDK normalizes forced results to action:'optional' + isForceUpgrade:true,
  // and the server explicitly mandates them even at an equal/lower version
  // (forced reinstall/rollback). Stale mirrors only ever offer optional ones.
  if (
    result.action === 'optional' &&
    !result.isForceUpgrade &&
    result.version &&
    compareVersions(result.version, currentVersion) <= 0
  ) {
    return null
  }
  return result
}

/**
 * Download the update package for a check result through the SDK (https-only
 * streaming, sha256 checksum gate, atomic placement). Progress is reported
 * via the per-call callback AND the client's `onDownloadProgress` listeners.
 * Never throws — failures come back as `{ ok: false, error }`. Install +
 * restart stay App-layer.
 */
export async function downloadUpdate(
  cfg: LianXiaConfig,
  result: NormalizedUpgradeResult,
  destPath: string,
  onProgress?: (p: DownloadProgress) => void,
): Promise<DownloadUpdateOutcome> {
  const ctx = getSessionContext(cfg)
  if (!ctx) return { ok: false, error: 'lianxia is not provisioned; update download unavailable' }
  return sdkDownloadUpdate(ctx.client, result, destPath, onProgress)
}
