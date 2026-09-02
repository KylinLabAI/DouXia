/**
 * lianxia/client.ts — LianXia client wrapper (Phase 1 skeleton).
 *
 * The plan §3 introduces `src/main/lianxia/client.ts` to encapsulate the
 * `@lianxia/sdk` `LianXiaClient`. The SDK is not yet published to a consumer
 * npm registry (§6 risk #2), so this project vendors a minimal, dependency-free
 * client surface instead of importing `@lianxia/sdk` at runtime. Later phases
 * (P2 registration/OAuth, P3 licensing, P4 upgrade) add the network methods on
 * top of this `request` core.
 *
 * Layer-1 pure-client security (D1): the desktop app NEVER holds app_secret.
 * Only the baseUrl / appId / platform public key are configured; userToken may
 * be set after OAuth login and is sent as a Bearer token.
 */
import { info } from '../../shared/logger'
import type { LianXiaConfig } from './config'

/** LianXia `userToken` (Bearer) attachment, injected after OAuth login. */
export type UserTokenUpdater = (token: string | null) => void

/** Result of anonymous registration (Layer-1, no app_secret). */
export interface AnonymousRegisterResult {
  user_id: string
  token: string
}

/** Authorize URL returned for a provider (微信/GitHub). */
export interface OAuthUrlResult {
  authorize_url: string
  state?: string
}

/** Successful OAuth callback → exchanged tokens + profile. */
export interface OAuthCallbackResult {
  access_token: string
  refresh_token?: string
  user: {
    user_id: string
    nickname?: string
    avatar_url?: string
    email?: string
  }
}

/** `/users/me` profile payload. */
export interface LoginUser {
  user_id: string
  nickname?: string
  avatar_url?: string
  email?: string
}

/** License/CRL network payload types (mirror the SDK, see licensing.ts). */
export interface LicenseCheckResult {
  license_id?: string
  status: string
  trial_expires_at?: string
  remaining_days?: number
  license_signature?: string
  message?: string
}

export interface CrlData {
  app_id: string
  entries: Array<{ license_id: string; revoked_at: string; reason?: string }>
  generated_at: string
}

export interface ActivateResult {
  license_id?: string
  status: string
  trial_expires_at?: string
  remaining_days?: number
  activated_at?: string
  license_signature?: string
  message: string
}

/** Upgrade-check result (mirrors the SDK `checkUpgrade` payload; upgrade.ts). */
export interface UpgradeCheckResult {
  action: string
  version?: string
  release_notes?: string
  download_url?: string
  file_size?: number
  checksum?: string
  is_force_upgrade: boolean
  source?: string
  source_config?: Record<string, unknown>
}

/**
 * Minimal, dependency-free LianXia HTTP client. Constructed with a resolved
 * config (baseUrl/appId/publicKeyHex). `appSecret` is always empty by design.
 */
export class LianXiaClient {
  private baseUrl: string
  private appId: string
  private userToken: string | null = null

  constructor(config: LianXiaConfig) {
    this.baseUrl = config.baseUrl
    this.appId = config.appId
  }

  /** Attach (or clear) the user OAuth token sent as `Authorization: Bearer`. */
  setUserToken(token: string | null): void {
    this.userToken = token
  }

  getAppId(): string {
    return this.appId
  }

  /**
   * Anonymous registration (Layer-1): mints a user bound to this device.
   * `ticket` is the optional PoW/challenge ticket; when the platform's default
   * difficulty is 0 (or no ticket is offered) callers omit it.
   * @throws on non-2xx / network failure so callers can degrade silently.
   */
  async registerAnonymous(device: { device_sn: string; os_type: string }, ticket?: string): Promise<AnonymousRegisterResult> {
    const body: Record<string, string> = { device_sn: device.device_sn, os_type: device.os_type }
    if (ticket) body.ticket = ticket
    return this.request<AnonymousRegisterResult>('/users/register-anonymous', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** Fetch the provider's authorize URL to open in the system browser. */
  async oauthAuthorizeUrl(provider: 'github' | 'wechat'): Promise<OAuthUrlResult> {
    const encoded = encodeURIComponent(provider)
    return this.request<OAuthUrlResult>(`/auth/oauth/authorize-url?provider=${encoded}`)
  }

  /** Exchange the OAuth `code` from the callback for tokens + profile. */
  async oauthCallback(provider: 'github' | 'wechat', code: string, state?: string): Promise<OAuthCallbackResult> {
    const body: Record<string, string> = { provider, code }
    if (state) body.state = state
    return this.request<OAuthCallbackResult>('/auth/oauth/callback', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** Current logged-in profile (`/users/me`); requires an attached user token. */
  async getCurrentUser(): Promise<LoginUser> {
    return this.request<LoginUser>('/users/me')
  }

  /** Revoke / clear the server-side session. */
  async logout(): Promise<void> {
    await this.request<void>('/auth/logout', { method: 'POST' })
  }

  /**
   * Anonymous trial license check (Layer-1, no app_secret). Bound to the
   * stable `deviceId`; app identity is sent via the `X-App-Id` header and the
   * body. `ticket` is the optional PoW/challenge ticket.
   */
  async anonymousTrialCheck(deviceId: string, ticket?: string): Promise<LicenseCheckResult> {
    const body: Record<string, string> = { app_id: this.appId, device_id: deviceId }
    if (ticket) body.ticket = ticket
    return this.request<LicenseCheckResult>('/licensing/anon/check', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /** Fetch the platform CRL (revocation list) for this app. */
  async getCrl(appSlug?: string): Promise<CrlData> {
    const slug = appSlug || this.appId
    return this.request<CrlData>(`/apps/${encodeURIComponent(slug)}/licensing/crl`)
  }

  /** Redeem an activation key code for a formal license (Layer-1). */
  async activateLicense(fingerprint: string, keyCode: string): Promise<ActivateResult> {
    return this.request<ActivateResult>('/licensing/activate', {
      method: 'POST',
      body: JSON.stringify({ fingerprint, key_code: keyCode }),
    })
  }

  /**
   * Upgrade check (Source A — LianXia-hosted). Layer-1 anonymous identity is
   * enough (per upgrade.md, the pure-client path uses the anonymous/device
   * identity; the active user token is attached when present). The server
   * decides the action and may attach the latest package for this platform.
   */
  async checkUpgrade(
    currentVersion: string,
    platform: string,
    channel = 'stable',
    fingerprint?: string,
  ): Promise<UpgradeCheckResult> {
    const body: Record<string, unknown> = { current_version: currentVersion, platform, channel }
    if (fingerprint) body.fingerprint = fingerprint
    return this.request<UpgradeCheckResult>('/upgrades/check', {
      method: 'POST',
      body: JSON.stringify(body),
    })
  }

  /**
   * Base fetch wrapper. Applies `X-App-Id` and, when set, the user Bearer
   * token. `app_secret` is deliberately never attached (Layer-1 client).
   */
  protected async request<T>(path: string, options: RequestInit = {}): Promise<T> {
    const headers: Record<string, string> = {
      'Content-Type': 'application/json',
      ...(options.headers as Record<string, string>),
    }
    if (this.appId) headers['X-App-Id'] = this.appId
    if (this.userToken) headers['Authorization'] = `Bearer ${this.userToken}`

    const url = `${this.baseUrl}${path}`
    info('lianxia', '[lianxia] request', { path, method: options.method ?? 'GET' })
    const resp = await fetch(url, { ...options, headers })
    if (!resp.ok) {
      const body = await resp.text()
      throw new Error(`LianXia API error ${resp.status}: ${body}`)
    }
    return resp.json() as Promise<T>
  }
}

/**
 * Create the LianXia client from resolved config. Returns `null` when the app
 * has not been provisioned (no app_id yet) so callers can degrade gracefully
 * instead of issuing doomed requests against an unknown app.
 */
export function createClient(config: LianXiaConfig): LianXiaClient | null {
  if (!config.appId) return null
  return new LianXiaClient(config)
}