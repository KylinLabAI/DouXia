/**
 * lianxia/config.ts — LianXia BaaS integration configuration (Phase 1).
 *
 * LianXia Layer-1 pure-client model (see docs/engineering/module/lianxia-integration.md):
 * the desktop app is a registered LianXia "app" and ships with built-in config
 * defaults baked into the packaged build. A desktop app NEVER holds the
 * app_secret (D1) — that credential is only used server-to-server and stays out
 * of this client. Per-app admin (assignment of the real app_id / Ed25519
 * public key) happens on the LianXia Admin Console; at build time those values
 * are baked here.
 *
 * Config resolution order: persisted settings overrides → packaged defaults.
 * No secret value is stored or read in this module (user tokens live in
 * secretStore in later phases).
 */
import { info, warn } from '../../shared/logger'

/** Fully-resolved LianXia client config (mirrors the SDK `LianXiaConfig` surface minus secrets). */
export interface LianXiaConfig {
  /** LianXia API base URL (root of the `/api/v1` endpoint space). */
  baseUrl: string
  /** LianXia "app" id assigned to DouXia on the Admin Console (S1 App Register). */
  appId: string
  /** Platform Ed25519 public key (hex) used later for offline license signature verification. */
  publicKeyHex: string
}

/** Settings keys backing LianXia config (persisted overrides). */
export const LIANXIA_SETTING_BASE_URL = 'lianxia_base_url'
export const LIANXIA_SETTING_APP_ID = 'lianxia_app_id'
export const LIANXIA_SETTING_PUBLIC_KEY = 'lianxia_public_key_hex'

/** Packaged build-time defaults. Empty app_id/public_key until the DouXia app is
 *  provisioned on LianXia; the plumbing still resolves and is overridable. */
export const LIANXIA_DEFAULT_BASE_URL = 'https://cs.kylinlab.tech/api/v1'
export const LIANXIA_DEFAULT_APP_ID = ''
export const LIANXIA_DEFAULT_PUBLIC_KEY = ''

/** Minimal settings accessor so the resolver stays testable outside Electron. */
export interface SettingsLike {
  get(key: string): string | null
}

/**
 * Resolve the effective LianXia config: persisted setting (if any) wins over
 * the packaged default. Never exposes a secret (there is none here).
 * @param settings settings accessor bound to the app DB (or a test stub).
 */
export function resolveConfig(settings: SettingsLike): LianXiaConfig {
  const baseUrl = settings.get(LIANXIA_SETTING_BASE_URL) ?? LIANXIA_DEFAULT_BASE_URL
  const appId = settings.get(LIANXIA_SETTING_APP_ID) ?? LIANXIA_DEFAULT_APP_ID
  const publicKeyHex = settings.get(LIANXIA_SETTING_PUBLIC_KEY) ?? LIANXIA_DEFAULT_PUBLIC_KEY

  const cfg: LianXiaConfig = { baseUrl, appId, publicKeyHex }
  info('lianxia', '[lianxia] config resolved', {
    base_url: baseUrl,
    app_id_configured: appId.length > 0,
    public_key_configured: publicKeyHex.length > 0,
  })
  if (!appId) warn('lianxia', '[lianxia] no app_id configured yet — app not provisioned on LianXia')
  return cfg
}