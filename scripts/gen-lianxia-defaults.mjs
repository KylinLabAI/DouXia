#!/usr/bin/env node
/**
 * gen-lianxia-defaults.mjs — bake the LianXia app identity into the build.
 *
 * AppAdmin registers "douxia" on the LianXia platform (Console → Apps, plus
 * Licensing → Signing Keys) and gets the NON-SECRET identity triple:
 *   baseUrl        e.g. https://lianxia.example.com/api/v1
 *   appId          platform app id (uuid)
 *   publicKeyHex   per-app Ed25519 public key(s) — a rotation window trusts
 *                  MORE than one key, so comma-separated values (or a JSON
 *                  array string) become the trust-set array.
 *
 * The values are safe in plaintext (§3.2 config layering — Thing 1 vs Thing 2):
 * they are baked into douxia-app/resources/lianxia.defaults.json, which
 * electron-builder ships inside the packaged app's Resources root; the
 * config loader merges them below the lianxia.json runtime override and the
 * keychain secrets.
 *
 * Env contract (all optional — see "modes" below):
 *   LIANXIA_BAKE_BASE_URL        prod API base (preferred name)
 *   LIANXIA_BAKE_APP_ID          prod app id (preferred name)
 *   LIANXIA_BAKE_PUBLIC_KEY_HEX  prod per-app public key (comma-sep or JSON array)
 *   LIANXIA_BASE_URL / LIANXIA_APP_ID / LIANXIA_PUBLIC_KEY_HEX
 *                                legacy names — kept as fallback when the
 *                                LIANXIA_BAKE_* variant is unset (CI secrets
 *                                migrate to the BAKE names at their own pace).
 *
 * The repo commits the REAL identity in `douxia-app/resources/lianxia.defaults.json`
 * (FaXia-style two-file model): it is the default for dev runs and packaging.
 * `douxia-app/resources/lianxia.defaults.production.json` is the committed
 * PRODUCTION TEMPLATE (baseUrl prefilled, appId/publicKeyHex empty) — CI
 * secrets (LIANXIA_BAKE_* / legacy LIANXIA_*) re-bake the real file at release
 * time; when the env names an appId but no baseUrl, the existing file's baseUrl
 * is reused as the fallback default endpoint.
 *
 * Modes:
 *   1. Any of the three env vars set    → write the file from env (enabled: true).
 *                                         An enabled bake whose host is loopback
 *                                         (localhost / 127.0.0.1 / ::1) is REFUSED:
 *                                         packaged builds ignore the dev override,
 *                                         so the localhost identity would ship and
 *                                         no end-user install could ever reach the
 *                                         service. Local development switches
 *                                         endpoints through the dev override file,
 *                                         not a baked default.
 *   2. No env vars, file exists         → keep it (a manually edited / previously
 *                                         baked file wins — idempotent builds).
 *   3. No env vars, no file             → write an empty placeholder (disabled).
 *
 * Packaging gate: LIANXIA_BAKE_REQUIRE_IDENTITY=1 (set by build.py whenever the
 * build will be packaged or published) exits 3 when the final file lacks the
 * FULL triple (baseUrl + appId + publicKeyHex) — a packaged build reads ONLY
 * this file, so shipping a template or a key-less bake would mean a permanently
 * broken integration on every end-user install.
 */
import { existsSync, readFileSync, writeFileSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = join(dirname(fileURLToPath(import.meta.url)), '..');
const OUT = join(ROOT, 'douxia-app', 'resources', 'lianxia.defaults.json');

// LIANXIA_BAKE_* names win; the legacy LIANXIA_* names stay as fallback so CI
// secrets can migrate at their own pace.
function bakeEnv(bakeName, legacyName) {
  return process.env[bakeName]?.trim() || process.env[legacyName]?.trim() || '';
}
let baseUrl = bakeEnv('LIANXIA_BAKE_BASE_URL', 'LIANXIA_BASE_URL');
const appId = bakeEnv('LIANXIA_BAKE_APP_ID', 'LIANXIA_APP_ID');
const rawKey = bakeEnv('LIANXIA_BAKE_PUBLIC_KEY_HEX', 'LIANXIA_PUBLIC_KEY_HEX');

// The committed repo file carries the production identity (two-file model).
// When a release pipeline injects the appId but not the baseUrl, fall back to
// the endpoint already recorded in the file (mode 1 then validates it like any
// explicit baseUrl — a loopback fallback still fails the build).
if (appId && !baseUrl && existsSync(OUT)) {
  try {
    const prev = JSON.parse(readFileSync(OUT, 'utf8'));
    const prevUrl = typeof prev?.baseUrl === 'string' ? prev.baseUrl.trim() : '';
    if (prevUrl) {
      baseUrl = prevUrl;
      console.log(`[lianxia-defaults] no LIANXIA_BAKE_BASE_URL — reusing existing baseUrl ${prevUrl}`);
    }
  } catch (e) {
    console.error(
      `[lianxia-defaults] note: existing ${OUT} is unreadable (${e instanceof Error ? e.message : String(e)}) — ` +
        'cannot reuse its baseUrl as the fallback default endpoint.'
    );
    /* unreadable existing file: leave baseUrl empty; the partial-env check reports it */
  }
}

// Accept "key1,key2" or a JSON array string → trust-set array.
function parseKeys(raw) {
  if (!raw) return '';
  if (raw.startsWith('[')) {
    try {
      const arr = JSON.parse(raw);
      if (Array.isArray(arr) && arr.every((k) => typeof k === 'string')) {
        return arr.map((k) => k.trim()).filter(Boolean);
      }
    } catch {
      /* fall through to comma parsing */
    }
  }
  const keys = raw.split(',').map((k) => k.trim()).filter(Boolean);
  return keys.length === 1 ? keys[0] : keys;
}

function writeDefaults(obj) {
  writeFileSync(OUT, JSON.stringify(obj, null, 2) + '\n', 'utf8');
  console.log(`[lianxia-defaults] wrote ${OUT}`);
}

// Loopback addresses a packaged build could never reach (the service must not
// run on the end user's machine, and packaged builds ignore the dev override).
// The whole 127.0.0.0/8 block is loopback, not just 127.0.0.1, and 0.0.0.0 is
// the "all interfaces" wildcard. URL.hostname serializes IPv6 literals WITH
// brackets — "[::1]" is the spelling that can match.
const LOOPBACK_HOSTS = new Set(['localhost', '127.0.0.1', '::1', '[::1]', '0.0.0.0']);

function isLoopbackHost(host) {
  return LOOPBACK_HOSTS.has(host) || /^127\./u.test(host);
}

/**
 * Validate an ENABLED identity's baseUrl. Returns null when acceptable, else a
 * human-readable reason. An enabled bake ships inside the packaged app, which
 * ignores the dev override, so it must be an absolute http(s) URL on a
 * non-loopback host — anything else would ship a service every end-user
 * install can never reach (or a local service that silently "works" only on
 * the build machine).
 */
function enabledIdentityProblem(baseUrl) {
  let parsed;
  try {
    parsed = new URL(baseUrl);
  } catch {
    return `baseUrl is not an absolute URL ("${baseUrl}")`;
  }
  if (parsed.protocol !== 'http:' && parsed.protocol !== 'https:') {
    return `baseUrl uses the unsupported protocol "${parsed.protocol}"`;
  }
  if (!parsed.hostname) return `baseUrl has no hostname ("${baseUrl}")`;
  const host = parsed.hostname.toLowerCase();
  if (isLoopbackHost(host)) return `baseUrl uses the loopback host "${host}" (${baseUrl})`;
  return null;
}

if (baseUrl || appId || rawKey) {
  // Partial env input would bake a "enabled but unconfigured" identity —
  // require the full triple and fail loudly otherwise.
  if (!baseUrl || !appId) {
    console.error(
      '[lianxia-defaults] partial LIANXIA_* env: baseUrl and appId must BOTH be set ' +
        '(publicKeyHex optional only when baking is intentionally deferred).'
    );
    process.exit(1);
  }
  // A release bake must never point at the build machine itself: packaged
  // builds ignore the dev override (src/main/lianxia/config.ts), so this
  // identity would ship as "License service: Unavailable" on every end-user
  // launch. Point local development at the data-dir override file instead.
  const problem = enabledIdentityProblem(baseUrl);
  if (problem) {
    console.error(
      `[lianxia-defaults] refusing to bake ENABLED defaults: ${problem} — a packaged ` +
        'build could never reach it (packaged builds ignore the dev override). Bake the ' +
        'production identity instead; local development switches endpoints through ' +
        '<userData>/lianxia.json or LIANXIA_DEV_OVERRIDE_PATH without touching the baked defaults.'
    );
    process.exit(2);
  }
  writeDefaults({ enabled: true, baseUrl, appId, publicKeyHex: parseKeys(rawKey) });
} else if (existsSync(OUT)) {
  // Idempotent: a baked file (from env in an earlier step, or hand-edited for a
  // local prod-identity build) is never silently reset by a later no-env build.
  let existing;
  try {
    existing = JSON.parse(readFileSync(OUT, 'utf8'));
  } catch (e) {
    console.error(
      `[lianxia-defaults] ${OUT} is not valid JSON — fix or delete it before building. ` +
        `(${e instanceof Error ? e.message : String(e)})`
    );
    process.exit(1);
  }
  // Re-validate the identity being kept: a hand-edited localhost file must not
  // survive a release build any more than an env bake would.
  if (existing?.enabled === true) {
    const problem = enabledIdentityProblem(
      typeof existing.baseUrl === 'string' ? existing.baseUrl : ''
    );
    if (problem) {
      console.error(
        `[lianxia-defaults] refusing to keep ENABLED defaults in ${OUT}: ${problem} — ` +
          'a packaged build could never reach it. Re-bake with a production identity.'
      );
      process.exit(2);
    }
    if (!existing.appId) {
      console.error(
        `[lianxia-defaults] refusing to keep ENABLED defaults in ${OUT} without an appId — ` +
          're-bake the identity or delete the file.'
      );
      process.exit(1);
    }
  }
  console.log(
    `[lianxia-defaults] keeping existing ${OUT}` +
      (existing?.appId ? ` (appId=${existing.appId})` : ' (placeholder)'),
  );
} else {
  writeDefaults({ enabled: false, baseUrl: '', appId: '', publicKeyHex: '' });
  console.log('[lianxia-defaults] placeholder written — set LIANXIA_BAKE_* env to bake a real identity');
}

// Packaging gate (build.py sets LIANXIA_BAKE_REQUIRE_IDENTITY=1 whenever the
// build will be packaged or published): a packaged release must carry a FULL
// identity. The committed file carries the production identity, so this only
// fires when the file was stripped to the template or a bake lost its key —
// shipping that would mean a permanently broken integration on every end-user
// install. An empty publicKeyHex is as fatal as a missing appId: the SDK
// treats an absent trust set as valid config, but then EVERY signature check
// fails (verified:false → status "invalid" → core features fail-closed on
// every end-user install). Compile-only / test builds (--no-package) are exempt.
if (process.env.LIANXIA_BAKE_REQUIRE_IDENTITY === '1') {
  let final;
  try {
    final = JSON.parse(readFileSync(OUT, 'utf8'));
  } catch {
    final = undefined;
  }
  const keys = final?.publicKeyHex;
  const hasKeys = typeof keys === 'string' ? keys.length > 0 : Array.isArray(keys) && keys.length > 0;
  const hasIdentity = !!final
    && typeof final.baseUrl === 'string' && final.baseUrl.length > 0
    && typeof final.appId === 'string' && final.appId.length > 0
    && hasKeys;
  if (!hasIdentity) {
    console.error(
      '[lianxia-defaults] LIANXIA_BAKE_REQUIRE_IDENTITY=1 but the baked defaults carry no ' +
        'complete identity (baseUrl + appId + publicKeyHex) — this build will be PACKAGED, ' +
        'and a packaged build reads only this file (the dev override is ignored). Set the ' +
        'LIANXIA_BAKE_BASE_URL / LIANXIA_BAKE_APP_ID / LIANXIA_BAKE_PUBLIC_KEY_HEX CI secrets ' +
        'on the release pipeline.'
    );
    process.exit(3);
  }
}
