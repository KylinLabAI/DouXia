/**
 * OAuth provider capability probe (TODO-021).
 *
 * The server endpoint is public: `GET /auth/oauth/providers` with an
 * `X-App-Id` header → `{ github: bool, wechat: bool }`. The probe answers a
 * THREE-STATE `OAuthProviderProbe`: `available` carries the capability,
 * `unreachable` means the request failed at the transport level (the account
 * entries are disabled), and `unknown` covers everything else (integration
 * off, a server error, an unreadable answer — the entries stay enabled).
 * Ported from FaXia's `src/core/lianxia/providers.test.ts`, adapted to
 * DouXia's `LianXiaConfig`.
 */
import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest'
import { LxError } from '@lianxia/sdk'
import { toLxError } from '@lianxia/sdk/dist/lxError.js'
import {
  OAUTH_PROVIDERS_TTL_MS,
  fetchOAuthProviders,
  isProviderNotConfiguredError,
  resetOAuthProviderCache,
} from '../src/main/lianxia/providers'
import type { LianXiaConfig } from '../src/main/lianxia/config'

function cfg(overrides: Partial<LianXiaConfig> = {}): LianXiaConfig {
  return {
    enabled: true,
    appSlug: 'douxia',
    baseUrl: 'http://localhost:8001/api/v1/',
    appId: '22222222-2222-2222-2222-222222222222',
    publicKeyHex: '',
    githubRepo: '',
    upgradeCachePath: '',
    ...overrides,
  }
}

function jsonResponse(body: unknown, status = 200): Response {
  return {
    ok: status >= 200 && status < 300,
    status,
    json: async () => body,
  } as unknown as Response
}

const fetchMock = vi.fn()

beforeEach(() => {
  resetOAuthProviderCache()
  fetchMock.mockReset()
  vi.stubGlobal('fetch', fetchMock)
})

afterEach(() => {
  vi.unstubAllGlobals()
  vi.useRealTimers()
})

describe('fetchOAuthProviders', () => {
  it('asks the capability endpoint app-scoped and parses both providers', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ github: true, wechat: false }))

    await expect(fetchOAuthProviders(cfg())).resolves.toEqual({
      kind: 'available',
      providers: { github: true, wechat: false },
    })
    expect(fetchMock).toHaveBeenCalledTimes(1)
    const [url, init] = fetchMock.mock.calls[0] as [string, RequestInit]
    // Trailing slashes are collapsed so the path cannot become `//auth/...`.
    expect(url).toBe('http://localhost:8001/api/v1/auth/oauth/providers')
    expect((init.headers as Record<string, string>)['X-App-Id']).toBe(
      '22222222-2222-2222-2222-222222222222',
    )
  })

  it('reuses a fresh answer instead of probing on every card open', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ github: true, wechat: true }))

    await fetchOAuthProviders(cfg())
    await fetchOAuthProviders(cfg())

    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('refetches once the short cache window has passed', async () => {
    vi.useFakeTimers()
    vi.setSystemTime(new Date('2026-11-04T00:00:00Z'))
    fetchMock.mockResolvedValue(jsonResponse({ github: false, wechat: false }))

    await fetchOAuthProviders(cfg())
    vi.setSystemTime(new Date(Date.now() + OAUTH_PROVIDERS_TTL_MS + 1))
    await fetchOAuthProviders(cfg())

    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('bypasses the cache when the manual Retry forces a refetch', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ github: true, wechat: true }))

    await fetchOAuthProviders(cfg())
    await fetchOAuthProviders(cfg())
    expect(fetchMock).toHaveBeenCalledTimes(1)

    // Retry (the ipc handler drops the cache via resetOAuthProviderCache;
    // `force` is the same door on the facade itself).
    await fetchOAuthProviders(cfg(), { force: true })
    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('keys the cache per server identity, not per install', async () => {
    fetchMock.mockResolvedValue(jsonResponse({ github: true, wechat: true }))

    await fetchOAuthProviders(cfg())
    // A different baseUrl re-probes even within the TTL window.
    await fetchOAuthProviders(cfg({ baseUrl: 'http://localhost:8002/api/v1/' }))

    expect(fetchMock).toHaveBeenCalledTimes(2)
  })

  it('reads a server error as reachable-but-unknown, never as down', async () => {
    // A 5xx is an answer: the service is up, only the capability is unknown.
    // Treating it as unreachable would grey out sign-in during a partial
    // outage of an unrelated endpoint.
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'nope' }, 500))
    await expect(fetchOAuthProviders(cfg())).resolves.toEqual({ kind: 'unknown' })
    // Failures are cached too: a down server must not be re-probed (with its
    // 3s timeout) on every card mount.
    await fetchOAuthProviders(cfg())
    expect(fetchMock).toHaveBeenCalledTimes(1)
  })

  it('reads an unreadable answer shape as unknown, not as "both disabled"', async () => {
    fetchMock.mockResolvedValueOnce(jsonResponse({ github: 'yes' }))
    await expect(fetchOAuthProviders(cfg())).resolves.toEqual({ kind: 'unknown' })
  })

  it('reads a 200 with a non-JSON body as unknown (the server still answered)', async () => {
    // A reverse proxy can return an HTML or plain-text error page with a 200.
    // Node's JSON.parse error embeds the first body characters — a page
    // starting with "Network error: …" matches the offline wording, so a parse
    // failure inside the fetch catch path would classify the reachable server
    // as `unreachable` and grey out sign-in. The parse must be kept apart.
    fetchMock.mockResolvedValueOnce({
      ok: true,
      status: 200,
      json: async () => {
        throw new SyntaxError('Unexpected token \'N\', "Network er"... is not valid JSON')
      },
    } as unknown as Response)
    await expect(fetchOAuthProviders(cfg())).resolves.toEqual({ kind: 'unknown' })
  })

  it('reads a transport failure as unreachable', async () => {
    fetchMock.mockRejectedValueOnce(new Error('connect ECONNREFUSED 127.0.0.1:8001'))
    await expect(fetchOAuthProviders(cfg())).resolves.toEqual({ kind: 'unreachable' })
  })

  it('walks the cause chain of fetch’s wrapper error', async () => {
    // Node's undici reports a refused host as `TypeError: fetch failed` and
    // keeps the real reason on `cause`. Testing the top-level message alone
    // would classify the live failure as `unknown` and leave every entry
    // enabled — the exact regression this probe guards against.
    const refused = Object.assign(new Error('connect ECONNREFUSED 127.0.0.1:8001'), {
      code: 'ECONNREFUSED',
    })
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed', { cause: refused }))
    await expect(fetchOAuthProviders(cfg())).resolves.toEqual({ kind: 'unreachable' })
  })

  it('treats a timeout / abort as unreachable', async () => {
    vi.useFakeTimers()
    fetchMock.mockImplementation(
      (_url: string, init: RequestInit) =>
        new Promise((_resolve, reject) => {
          init.signal?.addEventListener('abort', () =>
            reject(new DOMException('aborted', 'AbortError')),
          )
        }),
    )

    const pending = fetchOAuthProviders(cfg())
    await vi.advanceTimersByTimeAsync(3_001)
    await expect(pending).resolves.toEqual({ kind: 'unreachable' })
  })

  it('does not probe when the integration is disabled or unconfigured', async () => {
    // Off is a configuration state, not a reachability verdict: the card must
    // keep today's behaviour instead of disabling entries for a missing setup.
    await expect(fetchOAuthProviders(cfg({ enabled: false }))).resolves.toEqual({ kind: 'unknown' })
    await expect(fetchOAuthProviders(cfg({ appId: '' }))).resolves.toEqual({ kind: 'unknown' })
    await expect(fetchOAuthProviders(cfg({ baseUrl: '' }))).resolves.toEqual({ kind: 'unknown' })
    expect(fetchMock).not.toHaveBeenCalled()
  })
})

describe('isProviderNotConfiguredError', () => {
  it('recognizes the server-rendered wording of a provider without credentials', async () => {
    const github = toLxError('[service_unavailable] GitHub OAuth not configured (http 503)')
    expect(isProviderNotConfiguredError(github)).toBe(true)
    expect(
      isProviderNotConfiguredError(toLxError('[service_unavailable] WeChat OAuth not configured (http 503)')),
    ).toBe(true)
  })

  it('leaves unrelated failures to the normal error path', () => {
    expect(
      isProviderNotConfiguredError(new LxError('server', 'database exploded', { httpStatus: 503 })),
    ).toBe(false)
    expect(
      isProviderNotConfiguredError(new LxError('server', 'OAuth state expired', { httpStatus: 503 })),
    ).toBe(false)
    expect(isProviderNotConfiguredError(new Error('GitHub OAuth not configured'))).toBe(false)
    expect(isProviderNotConfiguredError(undefined)).toBe(false)
  })
})
