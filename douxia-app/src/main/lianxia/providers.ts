/**
 * lianxia/providers.ts — OAuth provider capability probe (TODO-021).
 *
 * Port of FaXia's `src/core/lianxia/providers.ts`. The Account page must not
 * send the user to a provider error page just because the GitHub/微信 buttons
 * are always rendered — today the LianXia backend has no GitHub/WeChat
 * credentials, so asking for an authorize URL strands the user in the browser.
 * The server publishes a public capability endpoint returning
 * `{ github: bool, wechat: bool }`.
 *
 * The probe answers a three-state result, because the card must tell "this
 * method has no credentials" apart from "the service is down right now":
 * `available` carries the capability, `unreachable` means the request failed
 * at the transport level, and `unknown` covers everything else (integration
 * off, an unreadable answer, a server error). Only a definitive verdict
 * disables entries; `unknown` keeps today's behaviour — the attempt is the
 * only way to find out.
 *
 * The answer is cached for a short time: the card asks for it every time it
 * mounts, and a capability change is rare enough that a minute of staleness
 * is an acceptable trade for not delaying every card open. A manual Retry
 * must see the service as it is now, so it drops the cached answer before
 * re-probing (`resetOAuthProviderCache` / the `force` option).
 */

import { LxError } from '@lianxia/sdk'
import type { LianXiaConfig } from './config'
import { info, warn } from '../../shared/logger'

export interface OAuthProviderAvailability {
  github: boolean
  wechat: boolean
}

export type OAuthProviderName = keyof OAuthProviderAvailability

/**
 * Three-state answer from the capability probe.
 *
 * - `available` — the server answered with a readable capability.
 * - `unreachable` — the request failed at the transport level (timeout,
 *   refused connection, DNS, abort), so the service is down *right now*.
 * - `unknown` — the integration is off/unconfigured, the server answered with
 *   an error, or the answer shape was unreadable. Reachability is genuinely
 *   unknown, so the card must not disable anything.
 */
export type OAuthProviderProbe =
  | { kind: 'available'; providers: OAuthProviderAvailability }
  | { kind: 'unreachable' }
  | { kind: 'unknown' }

/** How long a capability answer is reused before the next card open refetches. */
export const OAUTH_PROVIDERS_TTL_MS = 60_000

/** A hung endpoint must not hold the account card hostage. */
const REQUEST_TIMEOUT_MS = 3_000

interface CacheEntry {
  value: OAuthProviderProbe
  cachedAt: number
}

let cached: { key: string; entry: CacheEntry } | null = null

/** Drop the cached capability answer so the next probe asks the server again. */
export function resetOAuthProviderCache(): void {
  cached = null
}

function isAvailability(value: unknown): value is OAuthProviderAvailability {
  const v = value as Partial<OAuthProviderAvailability> | null | undefined
  return !!v && typeof v.github === 'boolean' && typeof v.wechat === 'boolean'
}

/**
 * Transport-failure wording test — the same offline discriminator the
 * `auth.ts` `outcomeFromError` mapping uses for an unreachable server.
 *
 * `fetch` reports a refused / unresolvable host as `TypeError: fetch failed`
 * and keeps the real reason (`ECONNREFUSED`, `ENOTFOUND`, the abort) on
 * `cause`. Testing `error.message` alone would classify the live failure as
 * `unknown` and leave every entry enabled, so the message test walks the
 * cause chain and also accepts fetch's own wrapper wording.
 */
const OFFLINE_FAILURE_HINT = /network|timeout|connection|refused|dns|unreachable|fetch failed|abort/i

function isTransportFailure(error: unknown): boolean {
  const parts: string[] = []
  let current: unknown = error
  for (let depth = 0; current != null && depth < 4; depth += 1) {
    if (current instanceof Error) {
      parts.push(current.name, current.message)
      current = (current as { cause?: unknown }).cause
    } else {
      parts.push(String(current))
      break
    }
  }
  return OFFLINE_FAILURE_HINT.test(parts.join(' '))
}

/**
 * Query the server's OAuth capability, or answer from the short-lived cache.
 * Never throws: every failure is one of the three states, and only a
 * transport-level failure reads as `unreachable`.
 */
export async function fetchOAuthProviders(
  cfg: LianXiaConfig,
  options: { force?: boolean } = {},
): Promise<OAuthProviderProbe> {
  if (!cfg.enabled || !cfg.appId || !cfg.baseUrl) return { kind: 'unknown' }
  const key = `${cfg.baseUrl}|${cfg.appId}`
  const now = Date.now()
  if (
    !options.force &&
    cached?.key === key &&
    now - cached.entry.cachedAt < OAUTH_PROVIDERS_TTL_MS
  ) {
    return cached.entry.value
  }

  const url = `${cfg.baseUrl.replace(/\/+$/, '')}/auth/oauth/providers`
  const controller = new AbortController()
  const timer = setTimeout(() => controller.abort(), REQUEST_TIMEOUT_MS)
  let probe: OAuthProviderProbe = { kind: 'unknown' }
  const started = Date.now()
  try {
    const resp = await fetch(url, {
      headers: { 'X-App-Id': cfg.appId, Accept: 'application/json' },
      signal: controller.signal,
    })
    if (resp.ok) {
      // A non-JSON body on a 200 (a reverse-proxy error page) must NOT reach
      // the transport catch below: Node's JSON.parse error embeds the first
      // body characters, so a page starting "Network error: …" could match the
      // offline hint and grey out sign-in although the server answered. Parse
      // failure is an unreadable answer → `unknown`.
      const body: unknown = await resp.json().catch(() => undefined)
      if (isAvailability(body)) {
        probe = { kind: 'available', providers: { github: body.github, wechat: body.wechat } }
      } else {
        warn('lianxia', '[lianxia] oauth providers answer has an unexpected shape', { url })
      }
    } else {
      // The server answered, so the service is reachable; only the capability
      // is unknown. A 5xx must not grey out sign-in.
      warn('lianxia', '[lianxia] oauth providers query rejected', { url, status: resp.status })
    }
  } catch (e) {
    const unreachable = isTransportFailure(e)
    probe = unreachable ? { kind: 'unreachable' } : { kind: 'unknown' }
    warn('lianxia', '[lianxia] oauth providers query failed', {
      url,
      unreachable,
      error: e instanceof Error ? e.message : String(e),
    })
  } finally {
    clearTimeout(timer)
  }
  info('lianxia', '[lianxia] oauth providers capability resolved', {
    url,
    durationMs: Date.now() - started,
    reachability: probe.kind,
    ...(probe.kind === 'available'
      ? { github: probe.providers.github, wechat: probe.providers.wechat }
      : {}),
  })
  // Cache the failure too: a down server would otherwise be re-probed on every
  // card mount, and the timeout would delay each one.
  cached = { key, entry: { value: probe, cachedAt: now } }
  return probe
}

/**
 * True when a sign-in attempt failed because the provider has no credentials
 * on the server.
 *
 * The SDK keeps the server's Display form as the `LxError` message (the
 * wording carries the status, `httpStatus` is not reliably set by every
 * transport path), so the wording is the discriminator — same reasoning as
 * FaXia's `license-state.ts` for trial denials. Requiring the OAuth wording
 * keeps unrelated 503s on the normal error path.
 */
export function isProviderNotConfiguredError(error: unknown): boolean {
  return (
    error instanceof LxError &&
    /oauth/i.test(error.message) &&
    /not\s+configured/i.test(error.message)
  )
}
