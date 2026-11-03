/**
 * LianXia OAuth browser round-trip (plan Phase E) — the main-process flow
 * state machine around the deep link `douxia://oauth/callback`.
 *
 * Pinned behavior:
 *   - URL classification: only this app's scheme/host/path counts, both the
 *     `douxia://oauth/callback` and `douxia:///oauth/callback` spellings, and
 *     the provider must be allowlisted;
 *   - begin → complete: the `state` issued at flow start must come back, the
 *     provider must match, and the state is burned after ONE use (replay
 *     refused);
 *   - a URL from a flow this app never started is refused before any SDK call.
 */
import { describe, it, expect, beforeEach, vi } from 'vitest'
import {
  OAUTH_CALLBACK_PROTOCOL,
  isOAuthProvider,
  isOAuthCallbackUrl,
  oauthCallbackProviderOf,
  isOAuthFlowPending,
  beginOAuthFlow,
  completeOAuthCallback,
  resetOAuthFlow,
} from '../src/main/lianxia/oauth-callback'

function callbackUrl(overrides: Record<string, string> = {}): string {
  const params = new URLSearchParams({ code: 'c-1', state: 's-1', provider: 'github', ...overrides })
  return `${OAUTH_CALLBACK_PROTOCOL}://oauth/callback?${params.toString()}`
}

describe('URL classification', () => {
  it("accepts this app's callback shape in both spellings", () => {
    expect(isOAuthCallbackUrl(callbackUrl())).toBe(true)
    expect(isOAuthCallbackUrl(callbackUrl().replace('://oauth/callback', ':///oauth/callback'))).toBe(true)
  })

  it('refuses other schemes, hosts and paths', () => {
    expect(isOAuthCallbackUrl('https://example.com/oauth/callback?code=x&state=y&provider=github')).toBe(false)
    expect(isOAuthCallbackUrl('fixxia://oauth/callback?code=x&state=y&provider=github')).toBe(false)
    expect(isOAuthCallbackUrl(`${OAUTH_CALLBACK_PROTOCOL}://oauth/other?code=x&state=y&provider=github`)).toBe(false)
    expect(isOAuthCallbackUrl('not a url')).toBe(false)
  })

  it('treats a consent-denied redirect (no code) as not a pending callback', () => {
    expect(isOAuthCallbackUrl(`${OAUTH_CALLBACK_PROTOCOL}://oauth/callback?state=s-1&provider=github`)).toBe(false)
  })

  it('extracts only allowlisted providers', () => {
    expect(oauthCallbackProviderOf(callbackUrl())).toBe('github')
    expect(oauthCallbackProviderOf(callbackUrl({ provider: 'wechat' }))).toBe('wechat')
    expect(oauthCallbackProviderOf(callbackUrl({ provider: 'evil' }))).toBeNull()
    expect(oauthCallbackProviderOf(callbackUrl({ provider: '' }))).toBeNull()
    expect(oauthCallbackProviderOf('https://example.com/?provider=github')).toBeNull()
  })

  it('keeps the provider allowlist closed', () => {
    expect(isOAuthProvider('github')).toBe(true)
    expect(isOAuthProvider('wechat')).toBe(true)
    expect(isOAuthProvider('google')).toBe(false)
    expect(isOAuthProvider('')).toBe(false)
  })
})

describe('begin → complete flow', () => {
  beforeEach(() => {
    resetOAuthFlow()
  })

  it('records the issued state and opens no browser itself', async () => {
    const authorizeUrl = vi.fn(async () => 'https://cs.kylinlab.tech/oauth/authorize?state=s-1&provider=github')
    const { url } = await beginOAuthFlow('github', authorizeUrl)
    expect(url).toContain('state=s-1')
    expect(authorizeUrl).toHaveBeenCalledWith('github')
    expect(isOAuthFlowPending()).toBe(true)
  })

  it('refuses to start when the authorize URL carries no state', async () => {
    await expect(beginOAuthFlow('github', async () => 'https://cs.kylinlab.tech/oauth/authorize?provider=github')).rejects.toThrow(
      /state/,
    )
    expect(isOAuthFlowPending()).toBe(false)
  })

  it('completes a matching callback and burns the state (one-time use)', async () => {
    const client = { oauthCallback: vi.fn(async () => ({})) }
    await beginOAuthFlow('github', async () => 'https://cs.kylinlab.tech/oauth/authorize?state=s-1')
    await expect(completeOAuthCallback(callbackUrl(), client)).resolves.toEqual({ provider: 'github' })
    expect(client.oauthCallback).toHaveBeenCalledWith('github', 'c-1', 's-1')
    expect(isOAuthFlowPending()).toBe(false)
    // Replay: the state was burned.
    await expect(completeOAuthCallback(callbackUrl(), client)).rejects.toThrow(/does not match/)
    expect(client.oauthCallback).toHaveBeenCalledTimes(1)
  })

  it('refuses a state from a flow this app never started', async () => {
    const client = { oauthCallback: vi.fn(async () => ({})) }
    await expect(completeOAuthCallback(callbackUrl({ state: 'foreign' }), client)).rejects.toThrow(/does not match/)
    expect(client.oauthCallback).not.toHaveBeenCalled()
  })

  it('refuses a provider that does not match the started flow', async () => {
    const client = { oauthCallback: vi.fn(async () => ({})) }
    await beginOAuthFlow('github', async () => 'https://cs.kylinlab.tech/oauth/authorize?state=s-1')
    await expect(completeOAuthCallback(callbackUrl({ provider: 'wechat' }), client)).rejects.toThrow(/provider does not match/)
    expect(client.oauthCallback).not.toHaveBeenCalled()
  })

  it('burns the state BEFORE the exchange runs (a failed exchange is not replayable)', async () => {
    const client = { oauthCallback: vi.fn(async () => { throw new Error('exchange failed') }) }
    await beginOAuthFlow('github', async () => 'https://cs.kylinlab.tech/oauth/authorize?state=s-1')
    await expect(completeOAuthCallback(callbackUrl(), client)).rejects.toThrow('exchange failed')
    expect(isOAuthFlowPending()).toBe(false)
    await expect(completeOAuthCallback(callbackUrl(), client)).rejects.toThrow(/does not match/)
  })

  it('completes a callback without a provider param through the pending flow', async () => {
    const client = { oauthCallback: vi.fn(async () => ({})) }
    await beginOAuthFlow('wechat', async () => 'https://cs.kylinlab.tech/oauth/authorize?state=s-9')
    const url = `${OAUTH_CALLBACK_PROTOCOL}://oauth/callback?code=c-9&state=s-9`
    await expect(completeOAuthCallback(url, client)).resolves.toEqual({ provider: 'wechat' })
    expect(client.oauthCallback).toHaveBeenCalledWith('wechat', 'c-9', 's-9')
    expect(isOAuthFlowPending()).toBe(false)
  })

  it('refuses a callback missing code or state', async () => {
    const client = { oauthCallback: vi.fn(async () => ({})) }
    await beginOAuthFlow('github', async () => 'https://cs.kylinlab.tech/oauth/authorize?state=s-1')
    await expect(completeOAuthCallback(callbackUrl({ code: '' }), client)).rejects.toThrow(/missing/)
    expect(client.oauthCallback).not.toHaveBeenCalled()
  })
})
