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
  upgradeAnonymousAccount,
  validateAccountUpgrade,
  emptyStatus,
  LIANXIA_SETTING_ANON_USER,
  LIANXIA_SETTING_USER_PROFILE,
  type AccountStatus,
  type AnonymousUser,
  type UserProfile,
  type AuthStore,
  type AccountUpgradeInput,
  type AccountUpgradeOutcome,
} from './auth'
export {
  validateAccountLogin,
  signInWithPassword,
  type AccountLoginInput,
  type AccountLoginField,
  type AccountLoginOutcome,
} from './account-login'
export {
  OAUTH_PROVIDERS_TTL_MS,
  fetchOAuthProviders,
  resetOAuthProviderCache,
  isProviderNotConfiguredError,
  type OAuthProviderAvailability,
  type OAuthProviderName,
  type OAuthProviderProbe,
} from './providers'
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
  defaultUpgradeCachePath,
  buildUpgradeConfig,
  upgradePlatform,
  checkForUpdate,
  downloadUpdate,
  type NormalizedUpgradeResult,
  type UpgradeConfig,
  type DownloadProgress,
  type DownloadUpdateOutcome,
} from './upgrade'
export {
  sliderChallengeOf,
  isSliderVerificationRejected,
  isSliderSolutionFor,
  getPendingSliderChallenge,
  getLastSliderRejection,
  resetPendingSliderChallenge,
  withSliderChallenge,
  type SliderRequest,
  type SliderRejection,
  type SliderRejectionKind,
} from './slider'
export {
  configureSliderBridge,
  requestSlider,
  runWithSlider,
  resolveSlider,
  cancelSlider,
  getDisplayedChallenge,
  type SliderBridgeDeps,
} from './slider-bridge'
export {
  OAUTH_CALLBACK_PROTOCOL,
  isOAuthProvider,
  isOAuthCallbackUrl,
  oauthCallbackProviderOf,
  isOAuthFlowPending,
  beginOAuthFlow,
  completeOAuthCallback,
  resetOAuthFlow,
  type BeginOAuthFlowOutcome,
  type CompleteOAuthCallbackOutcome,
} from './oauth-callback'
export {
  buildUpdateDestPath,
  installUpdate,
  type InstallDeps,
  type InstallOutcome,
} from './update-installer'
export {
  startUpdateCheckLoop,
  UPDATE_CHECK_FIRST_DELAY_MS,
  UPDATE_CHECK_INTERVAL_MS,
  type UpdateAvailablePayload,
  type UpdateCheckLoopDeps,
  type UpdateCheckTimers,
} from './update-check-scheduler'
export {
  getLastUpdate,
  recordUpdate,
  getPendingUpdatePath,
  recordPendingUpdatePath,
  isUpdateDownloading,
  setUpdateDownloading,
} from './update-lifecycle'
