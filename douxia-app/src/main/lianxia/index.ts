/**
 * lianxia/index.ts — LianXia BaaS integration module (Phase 1).
 *
 * Exposes the Layer-1 client surface used by IPC handlers: resolved config,
 * device identity, and (from later phases) registration/login/licensing/upgrade.
 * All LianXia-specific code lives under this module per the multi-vendor
 * isolation rule (AGENTS.md) — nothing here touches engines/* or existing ipc
 * handler signatures.
 */
export { resolveConfig, type LianXiaConfig } from './config'
export { getOrCreateDevice, deriveDeviceSn, type DeviceInfo, LIANXIA_SETTING_DEVICE } from './dispath'
export { LianXiaClient, createClient, type UserTokenUpdater } from './client'
export {
  registerAnonymousFlow,
  readAccountStatus,
  refreshProfile,
  oauthAuthorizeUrl,
  oauthCallback,
  logout,
  emptyStatus,
  attachStoredToken,
  LIANXIA_SETTING_ANON_USER,
  LIANXIA_SETTING_OAUTH_TOKEN,
  LIANXIA_SETTING_USER_PROFILE,
  type AccountStatus,
  type UserProfile,
  type AuthStore,
} from './auth'
export {
  verifyLicenseSignature,
  isRevoked,
  canonicalLicenseMessage,
  resolveLicenseStatus,
  evaluateLicense,
  currentLicenseView,
  refreshLicense,
  activateLicense,
  coreFeatureAllowed,
  coreFeatureBlockReason,
  LIANXIA_SETTING_LICENSE,
  LIANXIA_SETTING_CRL,
  type CachedLicense,
  type LicenseStatus,
  type LicenseStatusView,
  type LicenseCheckResult,
} from './licensing'
export {
  getUpgradeSource,
  getCachedUpgrade,
  compareVersions,
  toUpgradeView,
  currentUpgradeView,
  fetchGithubUpgrade,
  shouldRefresh,
  refreshUpgradeInfo,
  LIANXIA_SETTING_UPGRADE_SOURCE,
  LIANXIA_SETTING_UPGRADE_CACHE,
  LIANXIA_SETTING_GITHUB_REPO,
  CACHE_TTL_MS,
  REFRESH_INTERVAL_MS,
  type UpgradeSource,
  type CachedUpgrade,
  type UpgradeStatusView,
} from './upgrade'