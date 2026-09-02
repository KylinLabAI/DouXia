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