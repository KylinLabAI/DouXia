/**
 * lianxia/session.ts — LianXia SDK session / device / license composition.
 *
 * Per the SDK integration guide (D1), the Rust core owns HTTP, token storage,
 * device/likeness state, license verification and revocation. This module is
 * the app-side glue only: it creates and caches the SDK objects for the current
 * process, exposes the device fingerprint, and gives callers a null result when
 * the app is unprovisioned or the platform keychain is unavailable (the caller
 * then degrades to the offline cache).
 *
 * The device identity is persisted through the OS keychain (SDK
 * `createPlatformKeychainStorage`) and the fingerprint is SDK-assembled as
 * `lx1-<platform>-<device_sn>` — the app never supplies fingerprint sources.
 */
import {
  DeviceIdentity,
  LicenseManager,
  LianXiaClient,
  MemoryStorage,
  SessionManager,
  createPlatformKeychainStorage,
  type LogEvent,
  type SessionView,
  type SliderSolution,
  type Storage,
} from '@lianxia/sdk'
import { info, warn } from '../../shared/logger'
import type { LianXiaConfig } from './config'

/** SDK platform token (`DeviceIdentity.deriveFingerprint` input). */
export type OsType = 'macos' | 'windows' | 'linux'

/** The config slice the SDK needs (identity + slug + the enabled switch); extras are app-owned. */
export type LianXiaIdentity = Pick<LianXiaConfig, 'baseUrl' | 'appId' | 'publicKeyHex' | 'appSlug' | 'enabled'>

/** One process-wide SDK context per (baseUrl, appId). */
export interface SessionContext {
  client: LianXiaClient
  session: SessionManager
  device: DeviceIdentity
  /**
   * Shared storage injected into the SDK managers. In native mode the core
   * persists session/license state itself under `dataDir`; this storage backs
   * the device-identity record and the core's signing-key cache — it is never
   * the app database.
   */
  storage: Storage
}

/** Device identity + SDK fingerprint (both derived by the SDK, never by us). */
export interface DeviceFingerprint {
  deviceSn: string
  fingerprint: string
  storageKind: 'keychain' | 'app-data' | 'memory'
}

/** Bounded, renderer-safe reason for device-identity unavailability (TODO-047). */
export type DeviceIdentityReason =
  | 'keychain_unavailable'
  | 'sdk_unavailable'
  | 'app_not_provisioned'
  | 'none'

export interface DeviceIdentityStatus {
  available: boolean
  reason: DeviceIdentityReason
}

let context: SessionContext | null = null
let contextKey = ''
let lastDeviceIdentityReason: DeviceIdentityReason = 'none'

const KEYCHAIN_SIGNALS = /keychain|passwordvault|credential|secret service|secitem|kwallet|libsecret/i

/** Map an SDK identity error to a bounded reason without forwarding raw text. */
export function classifyDeviceIdentityError(err: unknown): Exclude<DeviceIdentityReason, 'none'> {
  const text = `${err instanceof Error ? err.name : ''} ${err instanceof Error ? err.message : String(err ?? '')}`
  return KEYCHAIN_SIGNALS.test(text) ? 'keychain_unavailable' : 'sdk_unavailable'
}

/** Map `process.platform` to the SDK's platform token. */
export function osType(platform: NodeJS.Platform = process.platform): OsType {
  if (platform === 'darwin') return 'macos'
  if (platform === 'win32') return 'windows'
  return 'linux'
}

/**
 * Electron userData dir for SDK persistence (session / license / signing-key
 * cache). Guarded so unit tests and CLI contexts (no Electron) fall back to the
 * SDK's memory storage instead of throwing.
 */
function dataDir(): string | undefined {
  if (typeof require !== 'function') return undefined
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as typeof import('electron')
    return typeof electron?.app?.getPath === 'function' ? electron.app.getPath('userData') : undefined
  } catch {
    return undefined
  }
}

/** E2E runs must never touch the OS credential store (TODO-028). */
const isE2E = process.env.DOUXIA_E2E === '1'

/** Credential backend per run mode: memory for E2E, OS keychain in production. */
export function selectSecretStorage(e2e: boolean): { storage: Storage; storageKind: 'memory' | 'keychain' } {
  return e2e
    ? { storage: new MemoryStorage(), storageKind: 'memory' }
    : { storage: createPlatformKeychainStorage(), storageKind: 'keychain' }
}

/** Structured SDK trace → app logger (URLs are redacted by the SDK). */
function logSink(event: LogEvent): void {
  const fields: Record<string, unknown> = {
    sdk_module: event.module,
    sdk_event: event.event,
    sdk_ok: event.ok,
  }
  if (event.requestId) fields.request_id = event.requestId
  if (event.path) fields.path = event.path
  if (typeof event.durationMs === 'number') fields.duration_ms = event.durationMs
  if (event.detail !== undefined) fields.detail = event.detail
  ;(event.ok ? info : warn)('lianxia', `[lianxia] sdk:${event.module}/${event.event}`, fields)
}

/** SDK client config (no secret ever: app_secret is server-to-server only). */
function clientConfig(identity: LianXiaIdentity) {
  return {
    baseUrl: identity.baseUrl,
    appId: identity.appId,
    publicKeyHex: identity.publicKeyHex || undefined,
    appSlug: identity.appSlug || 'douxia',
    dataDir: dataDir(),
    singletonGuard: true,
    logSink,
  }
}

/**
 * The process-wide SDK context for this app, or `null` when unprovisioned
 * (no app_id/baseUrl) or SDK context construction fails. Null means "degrade
 * to offline cache" for every caller — never a throw.
 */
export function getSessionContext(identity: LianXiaIdentity): SessionContext | null {
  // The `enabled` switch gates BEFORE any SDK construction: a disabled or inert
  // integration must never build a client, device identity or keychain storage.
  if (!identity.enabled || !identity.appId || !identity.baseUrl) return null
  const key = `${identity.baseUrl}\u0000${identity.appId}`
  if (context && contextKey === key) return context
  // A live client with `singletonGuard` blocks a second construction, so an
  // identity change (e.g. a dev override edit) must release the old one first.
  if (context) resetSessionContext()
  let client: LianXiaClient | null = null
  try {
    // One storage shared by every SDK manager: the device record and the core's
    // key cache survive restarts, and nothing secret lands in the app database.
    // E2E substitutes the SDK's in-memory storage so `DeviceIdentity.getOrCreate()`
    // still works but never spawns `security` (macOS) or pops a system keychain
    // dialog; production keeps the platform credential store.
    const { storage, storageKind } = selectSecretStorage(isE2E)
    client = new LianXiaClient(clientConfig(identity))
    const device = new DeviceIdentity({
      storage,
      storageKind,
      logSink,
    })
    const session = new SessionManager({ client, storage, logSink })
    context = { client, session, device, storage }
    contextKey = key
    return context
  } catch (err: unknown) {
    try {
      client?.dispose()
    } catch {
      /* best-effort release of a partially built context */
    }
    lastDeviceIdentityReason = classifyDeviceIdentityError(err)
    warn('lianxia', '[lianxia] SDK session unavailable (offline degrade)', {
      reason: lastDeviceIdentityReason,
    })
    context = null
    contextKey = ''
    return null
  }
}

/** Drop the cached context and release its native handle (identity change / tests). */
export function resetSessionContext(): void {
  if (context) {
    try {
      context.client.dispose()
    } catch {
      /* a failed release must not break the reset */
    }
  }
  context = null
  contextKey = ''
  lastDeviceIdentityReason = 'none'
}

/** Current SDK session snapshot, or `null` before any context exists. */
export function getCurrentSessionView(): SessionView | null {
  return context?.session.getView() ?? null
}

/** The SDK client for this identity, or `null` when unprovisioned. */
export function getClient(identity: LianXiaIdentity): LianXiaClient | null {
  return getSessionContext(identity)?.client ?? null
}

/**
 * Device identity + SDK fingerprint. `null` when unprovisioned or the SDK
 * identity backend cannot be used — callers keep the offline cache instead of
 * crashing.
 *
 * The fingerprint (`lx1-<os>-<deviceSn>`) is minted and persisted by the SDK.
 * The pre-SDK `lianxia_device` settings blob is intentionally orphaned (plan
 * risk table: a re-installed device re-registers its trial); the SDK exposes no
 * way to seed an external device_sn.
 */
export async function getDeviceFingerprint(identity: LianXiaIdentity): Promise<DeviceFingerprint | null> {
  const ctx = getSessionContext(identity)
  if (!ctx) return null
  try {
    const record = await ctx.device.getOrCreate()
    const fingerprint = ctx.device.deriveFingerprint({ platform: osType(), deviceSn: record.deviceSn })
    lastDeviceIdentityReason = 'none'
    return { deviceSn: record.deviceSn, fingerprint, storageKind: record.storageKind }
  } catch (err: unknown) {
    lastDeviceIdentityReason = classifyDeviceIdentityError(err)
    warn('lianxia', '[lianxia] device identity unavailable (offline degrade)', {
      reason: lastDeviceIdentityReason,
    })
    return null
  }
}

/** Bounded renderer-safe device-identity status derived from the existing error path. */
export async function getDeviceIdentityStatus(identity: LianXiaIdentity | null): Promise<DeviceIdentityStatus> {
  if (!identity || !identity.enabled || !identity.appId || !identity.baseUrl) {
    return { available: false, reason: 'app_not_provisioned' }
  }
  const device = await getDeviceFingerprint(identity)
  if (device) return { available: true, reason: 'none' }
  return {
    available: false,
    reason: lastDeviceIdentityReason === 'none' ? 'sdk_unavailable' : lastDeviceIdentityReason,
  }
}

/**
 * Restore the persisted session, then ensure an anonymous session exists.
 * Idempotent. A slider escalation (`SliderRequiredError`) is RETHROWN so the
 * caller can drive the CAPTCHA and retry with the solved trajectory (Phase E);
 * every other failure degrades to the current view so startup is never blocked.
 */
export async function ensureAnonymousSession(
  identity: LianXiaIdentity,
  sliderSolution?: SliderSolution,
): Promise<SessionView | null> {
  const ctx = getSessionContext(identity)
  if (!ctx) return null
  const device = await getDeviceFingerprint(identity)
  if (!device) return null
  try {
    // The core restores its persisted session inside `sessionEnsureAnonymous`
    // and re-registers only when no valid anonymous session exists (idempotent).
    const view = await ctx.session.ensureAnonymousSession(device.deviceSn, osType(), sliderSolution)
    info('lianxia', '[lianxia] anonymous session ready', {
      state: view.state,
      is_anonymous: view.isAnonymous ?? false,
      storage_kind: device.storageKind,
    })
    return view
  } catch (err: unknown) {
    const name = err instanceof Error ? err.name : ''
    if (name === 'SliderRequiredError') {
      info('lianxia', '[lianxia] slider challenge required (anonymous session)')
      throw err
    }
    warn('lianxia', '[lianxia] anonymous session failed (offline degrade)', {
      error: err instanceof Error ? err.message : String(err),
    })
    return ctx.session.getView()
  }
}

/**
 * LicenseManager for this identity/fingerprint. The core owns restore,
 * verification, CRL and grace; this manager is the FFI delegate.
 */
export function createLicenseManager(
  identity: LianXiaIdentity,
  fingerprint: string,
  userId?: string | null,
): LicenseManager | null {
  const ctx = getSessionContext(identity)
  if (!ctx) return null
  return new LicenseManager({
    client: ctx.client,
    fingerprint,
    appId: identity.appId,
    appSlug: identity.appSlug || 'douxia',
    userId: userId ?? null,
    publicKeyHex: identity.publicKeyHex || null,
    storage: ctx.storage,
    logSink,
  })
}
