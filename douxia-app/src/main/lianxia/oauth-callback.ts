/**
 * lianxia/oauth-callback.ts — the OAuth browser round-trip (LianXia
 * TODO-019), ported from FaXia `src/core/lianxia/oauth-callback.ts` with the
 * DouXia deep-link scheme (`douxia://oauth/callback`).
 *
 * The sign-in opens the system browser; the server redirects to
 * `douxia://oauth/callback?code=…&state=…` and the OS hands the URL back to
 * the running instance (`open-url` / `second-instance`). This module keeps
 * that hand-off honest:
 *   - `beginOAuthFlow` remembers which `state` this app asked for, so a
 *     redirect can be attributed to a flow this app started;
 *   - `isOAuthCallbackUrl` accepts only this app's scheme, so a random page
 *     cannot push an OAuth-looking URL at the app;
 *   - `completeOAuthCallback` refuses a `state` that was never issued (replay
 *     / CSRF) and burns it after one use.
 */
import type { OAuthProvider } from '@lianxia/sdk'
import { info, warn } from '../../shared/logger'

/**
 * The OS-level deep link this app answers. Must match:
 *   - electron-builder.yml `protocols.schemes` (packaged builds), and
 *   - the dev registration via `app.setAsDefaultProtocolClient('douxia')`.
 */
export const OAUTH_CALLBACK_PROTOCOL = 'douxia'

const OAUTH_CALLBACK_HOST = 'oauth'
const OAUTH_CALLBACK_PATH = '/callback'
const OAUTH_CALLBACK_URL_PREFIX = `${OAUTH_CALLBACK_PROTOCOL}://${OAUTH_CALLBACK_HOST}${OAUTH_CALLBACK_PATH}`
/** The empty-authority spelling some Windows browsers hand over. */
const OAUTH_CALLBACK_URL_PREFIX_ALT = `${OAUTH_CALLBACK_PROTOCOL}:///${OAUTH_CALLBACK_HOST}${OAUTH_CALLBACK_PATH}`

/**
 * The URL shapes this app's OS deep link may deliver. Some Windows browsers
 * normalize custom-scheme redirects to the empty-authority form
 * (`douxia:///oauth/callback`), so both spellings count.
 */
function isCallbackUrlShape(url: string): boolean {
  return url.startsWith(OAUTH_CALLBACK_URL_PREFIX) || url.startsWith(OAUTH_CALLBACK_URL_PREFIX_ALT)
}

/**
 * Providers this build can sign in through. The server owns the rest of the
 * vocabulary; anything else is refused before a browser window is opened.
 */
export function isOAuthProvider(provider: string): provider is OAuthProvider {
  return provider === 'github' || provider === 'wechat'
}

/**
 * The provider of a callback URL, or `null` when the URL is not this app's
 * OAuth callback shape at all.
 *
 * Accepts both `douxia://oauth/callback` and the `douxia:///oauth/callback`
 * spelling some Windows browsers hand over. The provider is only trusted when
 * it is one of the allowlisted ones — the token exchange re-checks it against
 * the pending flow, so a tampered URL cannot pick an arbitrary provider.
 */
export function oauthCallbackProviderOf(url: string): OAuthProvider | null {
  if (!isCallbackUrlShape(url)) return null
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    return null
  }
  const provider = parsed.searchParams.get('provider')
  return provider !== null && isOAuthProvider(provider) ? provider : null
}

/**
 * True when the URL is this app's OAuth callback (any provider — the provider
 * check happens against the pending flow, not the URL). A consent-denied
 * redirect carries no `code`, so it is not a pending callback either — this
 * keeps such redirects out of the completion path (FaXia parity).
 */
export function isOAuthCallbackUrl(url: string): boolean {
  if (!isCallbackUrlShape(url)) return false
  try {
    return new URL(url).searchParams.has('code')
  } catch {
    return false
  }
}

// One flow at a time: a second sign-in replaces the pending one.
let pendingState: string | null = null
let pendingProvider: OAuthProvider | null = null

/** True while a browser sign-in round-trip is in flight. */
export function isOAuthFlowPending(): boolean {
  return pendingState !== null
}

/** Test-only: drop a pending flow left behind by an interrupted sign-in. */
export function resetOAuthFlow(): void {
  pendingState = null
  pendingProvider = null
}

export interface BeginOAuthFlowOutcome {
  url: string
}

/**
 * Start a sign-in: resolve the authorize URL from the SDK and remember the
 * `state` this app issued so the redirect can be validated. The caller opens
 * the returned URL in the system browser.
 */
export async function beginOAuthFlow(
  provider: OAuthProvider,
  authorizeUrl: (provider: OAuthProvider) => Promise<string>,
): Promise<BeginOAuthFlowOutcome> {
  const url = await authorizeUrl(provider)
  let state: string | null = null
  try {
    state = new URL(url).searchParams.get('state')
  } catch {
    state = null
  }
  if (!state) {
    throw new Error('authorize URL did not include a state parameter; cannot validate the redirect')
  }
  pendingState = state
  pendingProvider = provider
  info('lianxia', '[lianxia] OAuth flow started', { provider })
  return { url }
}

export interface CompleteOAuthCallbackOutcome {
  provider: OAuthProvider
}

/**
 * Finish a sign-in from the browser redirect: validate the redirect against
 * the pending flow, burn the `state`, and run the code exchange + profile
 * fetch through the SDK client.
 *
 * The pending flow is dropped BEFORE the exchange runs — a failed exchange
 * must not leave a replayable `state` behind.
 */
export async function completeOAuthCallback(
  url: string,
  client: {
    /** DouXia awaits this and lets the auth layer own the profile caching. */
    oauthCallback: (provider: OAuthProvider, code: string, state: string) => Promise<unknown>
  },
): Promise<CompleteOAuthCallbackOutcome> {
  if (!isCallbackUrlShape(url)) {
    throw new Error(`not a DouXia OAuth callback URL: ${url.slice(0, 64)}`)
  }
  let parsed: URL
  try {
    parsed = new URL(url)
  } catch {
    throw new Error(`not a DouXia OAuth callback URL: ${url.slice(0, 64)}`)
  }
  const code = parsed.searchParams.get('code')
  const state = parsed.searchParams.get('state')
  if (!code || !state) {
    warn('lianxia', '[lianxia] OAuth callback missing code or state', { hasCode: !!code })
    throw new Error('OAuth callback is missing the code or state parameter')
  }
  if (pendingState === null || state !== pendingState) {
    warn('lianxia', '[lianxia] OAuth callback state mismatch (replay or foreign redirect)')
    throw new Error('OAuth callback does not match a sign-in this app started')
  }
  // The redirect may omit the `provider` param (server contract); the pending
  // flow is then the authority. A param that disagrees with the flow — or is
  // not allowlisted — is refused (FaXia parity).
  const providerParam = parsed.searchParams.get('provider')
  if (providerParam !== null && (!isOAuthProvider(providerParam) || providerParam !== pendingProvider)) {
    warn('lianxia', '[lianxia] OAuth callback provider mismatch', { expected: pendingProvider, got: providerParam })
    throw new Error('OAuth callback provider does not match the sign-in that was started')
  }
  if (!pendingProvider) {
    throw new Error('OAuth callback provider does not match the sign-in that was started')
  }
  const provider: OAuthProvider = pendingProvider
  pendingState = null
  pendingProvider = null
  await client.oauthCallback(provider, code, state)
  info('lianxia', '[lianxia] OAuth sign-in completed', { provider })
  return { provider }
}
