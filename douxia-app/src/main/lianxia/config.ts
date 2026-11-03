/**
 * lianxia/config.ts — DouXia's composition over the LianXia SDK config loader.
 *
 * The SDK owns the identity contract (`baseUrl` / `appId` / `publicKeyHex`) and
 * its precedence rules: dev override > baked defaults when unpackaged, and
 * packaged builds IGNORE the dev override entirely (anti re-pointing). DouXia only:
 *   1. reads the baked defaults file (`douxia-app/resources/lianxia.defaults.json`,
 *      generated at build time by scripts/gen-lianxia-defaults.mjs and shipped
 *      inside the packaged Resources root),
 *   2. reads the dev override file (`<userData>/lianxia.json`, dev only),
 *   3. keeps the app-specific extras the SDK does not model (`enabled`,
 *      `appSlug`, `githubRepo`, `upgradeCachePath`).
 *
 * No secrets here: `appSecret` is server-to-server only and the SDK fails fast if
 * one appears in a pure-client build. Device/session tokens live in the OS
 * keychain through the SDK's Storage adapters (see session.ts in Phase C).
 */
import { existsSync, readFileSync } from 'node:fs'
import { dirname, join, resolve as resolvePath } from 'node:path'
import { loadConfig, LxConfigError, type BakedConfig, type DevOverrideConfig } from '@lianxia/sdk'
import { info, warn } from '../../shared/logger'

/** Fully-resolved LianXia config: SDK identity + DouXia app extras. */
export interface LianXiaConfig {
  /** LianXia API base URL (root of the `/api/v1` endpoint space). */
  baseUrl: string
  /** LianXia "app" id assigned to DouXia on the LianXia console. */
  appId: string
  /** Comma-joined Ed25519 trust set (rotation RT2); empty when none is baked. */
  publicKeyHex: string
  /** False when no identity is configured anywhere (inert integration). */
  enabled: boolean
  /** This app's slug on the LianXia platform (CRL / upgrade routes are slug-addressed). */
  appSlug: string
  /** GitHub repo "owner/name" used as the upgrade fallback source. */
  githubRepo: string
  /** Local cache file for upgrade check results. */
  upgradeCachePath: string
}

/** Minimal settings accessor kept for the legacy `resolveConfig()` call shape. */
export interface SettingsLike {
  get(key: string): string | null
}

/** This app's slug on the LianXia platform. */
const APP_SLUG = 'douxia'

/** Baked defaults filename — same contract as scripts/gen-lianxia-defaults.mjs. */
const BAKED_FILENAME = 'lianxia.defaults.json'

interface AppExtras {
  enabled: boolean
  appSlug: string
  githubRepo: string
  upgradeCachePath: string
}

const DEFAULT_EXTRAS: AppExtras = {
  enabled: false,
  appSlug: APP_SLUG,
  githubRepo: '',
  upgradeCachePath: '',
}

function nonEmptyString(value: unknown): string | undefined {
  return typeof value === 'string' && value.trim().length > 0 ? value.trim() : undefined
}

function readJson(path: string | null): Record<string, unknown> | undefined {
  if (!path || !existsSync(path)) return undefined
  try {
    const parsed: unknown = JSON.parse(readFileSync(path, 'utf8'))
    return parsed && typeof parsed === 'object' && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : undefined
  } catch {
    return undefined // malformed file — treated as absent, never blocks startup
  }
}

/**
 * Electron userData dir for the dev override file. Guarded so unit tests / CLI
 * contexts (no Electron runtime) degrade to "no dev file" instead of throwing.
 */
function userDataDir(): string | null {
  if (typeof require !== 'function') return null
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as typeof import('electron')
    const app = electron?.app
    return typeof app?.getPath === 'function' ? app.getPath('userData') : null
  } catch {
    return null // not running inside Electron (vitest / plain node)
  }
}

/** Dev-only override file: env override first (tests / sandboxes), else `<userData>/lianxia.json`. */
function devOverridePath(): string | null {
  const fromEnv = process.env.LIANXIA_DEV_OVERRIDE_PATH
  if (fromEnv) return fromEnv
  const dataDir = userDataDir()
  return dataDir ? join(dataDir, 'lianxia.json') : null
}

/**
 * Locate the baked defaults file (same contract as gen-lianxia-defaults.mjs).
 *
 * Packaged builds read ONLY the file bundled into the app (electron-builder
 * ships ./resources/ to the Resources root via extraResources). Honouring an
 * env var or the cwd tree there would let a crafted launch environment re-point
 * the license authority — exactly what the SDK's "packaged ignores dev"
 * rule guards against. Env / walk-up are for unpackaged (dev, CLI, tests).
 */
function bakedDefaultsPath(isPackaged: boolean): string | null {
  const resourcesPath = (process as NodeJS.Process & { resourcesPath?: string }).resourcesPath
  if (isPackaged) {
    return resourcesPath ? join(resourcesPath, 'resources', BAKED_FILENAME) : null
  }
  const fromEnv = process.env.LIANXIA_DEFAULTS_PATH
  if (fromEnv) return fromEnv
  if (resourcesPath) {
    const p = join(resourcesPath, 'resources', BAKED_FILENAME)
    if (existsSync(p)) return p
  }
  // Dev GUI / CLI from a checkout: walk up from cwd looking for the app's
  // resources/ dir (bounded depth — never escapes to the filesystem root).
  let dir = resolvePath(process.cwd())
  for (let i = 0; i < 6; i++) {
    const p = join(dir, 'resources', BAKED_FILENAME)
    if (existsSync(p)) return p
    const parent = dirname(dir)
    if (parent === dir) break
    dir = parent
  }
  return null
}

/**
 * Mirror the SDK's "packaged" detection (the SDK drops the dev override in
 * packaged runs). Passing this explicitly keeps the app extras and the SDK
 * identity on the same branch.
 */
function detectIsPackaged(): boolean {
  const proc = process as NodeJS.Process & { defaultApp?: boolean }
  if (proc.versions?.electron) return proc.defaultApp !== true
  if (typeof process.env.NODE_ENV === 'string') return process.env.NODE_ENV === 'production'
  return false
}

/** App extras merge per-field: dev > baked > defaults. */
function pickExtras(baked: Record<string, unknown> | undefined, dev: Record<string, unknown> | undefined): AppExtras {
  const out: AppExtras = { ...DEFAULT_EXTRAS }
  for (const doc of [baked, dev]) {
    if (!doc) continue
    if (typeof doc.enabled === 'boolean') out.enabled = doc.enabled
    const slug = nonEmptyString(doc.appSlug)
    if (slug) out.appSlug = slug
    if (typeof doc.githubRepo === 'string') out.githubRepo = doc.githubRepo
    if (typeof doc.upgradeCachePath === 'string') out.upgradeCachePath = doc.upgradeCachePath
  }
  return out
}

function hasIdentity(doc: Record<string, unknown> | undefined): boolean {
  return !!doc
    && typeof doc.baseUrl === 'string' && doc.baseUrl.length > 0
    && typeof doc.appId === 'string' && doc.appId.length > 0
}

/**
 * Resolve the full LianXia config. Identity comes exclusively from the SDK
 * loader (dev override > baked defaults when unpackaged; packaged builds ignore
 * the dev file). `enabled` follows the same precedence through `pickExtras`.
 * When no identity is configured anywhere the config is inert: empty identity,
 * `enabled: false`, no error.
 */
export function loadLianXiaConfig(): LianXiaConfig {
  const isPackaged = detectIsPackaged()
  const rawDev = isPackaged ? undefined : readJson(devOverridePath())
  const bakedRaw = readJson(bakedDefaultsPath(isPackaged))

  const extras = pickExtras(bakedRaw, rawDev)
  const enabled = extras.enabled

  if (!hasIdentity(bakedRaw) && !hasIdentity(rawDev)) {
    // Nothing to talk to: keep the integration inert regardless of the flags.
    return { ...extras, enabled: false, baseUrl: '', appId: '', publicKeyHex: '' }
  }

  // The SDK enforces the identity schema and the packaged-ignores-dev rule.
  const identity = loadConfig({
    baked: bakedRaw as BakedConfig | undefined,
    devOverride: rawDev as DevOverrideConfig | undefined,
    isPackaged,
  })
  return {
    ...extras,
    enabled,
    baseUrl: identity.baseUrl,
    appId: identity.appId,
    publicKeyHex: identity.publicKeyHex ?? '',
  }
}

/**
 * Resolve the effective LianXia config for the main process.
 *
 * Identity is SDK-owned now (dev override > baked defaults when unpackaged;
 * packaged builds ignore the dev file); the old settings-backed overrides are
 * deliberately gone. The parameter only keeps
 * the existing `resolveConfig({ get: getSetting })` call sites compiling until
 * the wiring phase swaps in the SDK-backed engine — it is ignored.
 */
export function resolveConfig(_settings?: SettingsLike): LianXiaConfig {
  const cfg = loadLianXiaConfig()
  info('lianxia', '[lianxia] config resolved', {
    base_url: cfg.baseUrl,
    app_id_configured: cfg.appId.length > 0,
    public_key_configured: cfg.publicKeyHex.length > 0,
    enabled: cfg.enabled,
    app_slug: cfg.appSlug,
  })
  if (!cfg.appId) warn('lianxia', '[lianxia] no app_id baked — app not provisioned on LianXia')
  return cfg
}

export { LxConfigError }
