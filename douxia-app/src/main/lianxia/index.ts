/**
 * lianxia/index.ts — LianXia BaaS integration barrel (Phase 1/3).
 *
 * One import surface for IPC/startup. The SDK owns HTTP, token storage, device
 * identity, license verification and upgrade orchestration; the modules below
 * are the app-side facades and offline caches.
 *
 * All LianXia-specific code lives under this module per the multi-vendor
 * isolation rule (AGENTS.md) — nothing here touches engines/* or existing ipc
 * handler signatures.
 */
export { resolveConfig, loadLianXiaConfig, LxConfigError, type LianXiaConfig } from './config'
export {
  osType,
  getSessionContext,
  resetSessionContext,
  getCurrentSessionView,
  getClient,
  getDeviceFingerprint,
  ensureAnonymousSession,
  createLicenseManager,
  type LianXiaIdentity,
  type OsType,
  type SessionContext,
  type DeviceFingerprint,
} from './session'
export {
  registerAnonymousFlow,
  readAccountStatus,
  getAnonUser,
  getCachedProfile,
  refreshProfile,
  oauthAuthorizeUrl,
  oauthCallback,
  logout,
  emptyStatus,
  LIANXIA_SETTING_ANON_USER,
  LIANXIA_SETTING_USER_PROFILE,
  type AccountStatus,
  type AnonymousUser,
  type UserProfile,
  type AuthStore,
} from './auth'
export {
  resolveLicenseStatus,
  evaluateLicense,
  currentLicenseView,
  refreshLicense,
  activateLicense,
  coreFeatureAllowed,
  coreFeatureBlockReason,
  LIANXIA_SETTING_LICENSE,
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
  type UpgradeCheckResult,
} from './upgrade'
