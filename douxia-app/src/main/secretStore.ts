/**
 * secretStore.ts — encrypted storage for sensitive settings.
 *
 * Sensitive keys (API keys, tokens, cookies) MUST NOT be stored in plaintext
 * in the local SQLite database. This module encrypts them at rest using
 * Electron's `safeStorage` (OS keychain-backed on macOS/Windows, libsecret on
 * Linux). The DB only ever holds ciphertext.
 *
 * Design goals:
 *  - Zero changes required at call sites: database.getSetting/setSetting detect
 *    secret keys and transparently encrypt/decrypt.
 *  - Backward compatible: values already stored in plaintext (old DBs) are
 *    detected on read (decrypt fails) and transparently re-encrypted on next write.
 *  - Graceful fallback: if safeStorage is unavailable (e.g. headless tests, Linux
 *    without libsecret), the value is stored in PLAINTEXT and logged at ERROR level
 *    (loud, never silent). This is an insecure path — ensure the host has a keychain.
 *  - Readiness-aware (TODO-014): safeStorage is only usable after Electron's
 *    'ready' event, but this module is imported BEFORE ready (index.ts →
 *    database.ts → secretStore.ts). Availability is therefore resolved lazily on
 *    first use after ready — never cached from a pre-ready (module-load) check,
 *    which would falsely report plaintext storage on healthy hosts.
 *
 * SECURITY NOTE: when the fallback path is active, getAllSettings() still returns a
 * masked value to the renderer, but the on-disk DB row is plaintext. Production
 * deployments on Linux MUST ship libsecret (or gnome-keyring) so encryption is on.
 */

import { app, safeStorage } from 'electron'
import { error as L_error, info as L_info } from '../shared/logger'

/** Keys whose values must be encrypted at rest. */
export const SECRET_KEYS = new Set<string>([
  'ai_credentials', // per-provider AI credentials (apiKey + baseUrl), JSON string
  // LianXia session/license state is owned by the SDK core (keychain + its own
  // app-data dir) — deliberately NOT persisted in the app DB (Phase C).
  // Add vendor tokens/cookies here as they are persisted, e.g.:
  // 'vendor_gpt_token', 'vendor_deepseek_token',
])

/** Prefix marker for ciphertext so we can distinguish it from plaintext on read. */
const CIPHER_PREFIX = 'enc::'

/**
 * Process-wide secret-storage health. The fallback (plaintext) path is INSECURE
 * and must be surfaced to the user — it is NOT silent. UI should query
 * getSecretStorageStatus() and show a hard warning when `encryptionActive` is false
 * or `decryptFailed` is true. (See code-review follow-ups #1/#2/#5.)
 *
 * `null` means "not yet resolved after ready" (TODO-014): a pre-ready answer is
 * unreliable and must never be cached here.
 */
let encryptionActive: boolean | null = null
let decryptFailed = false

function safeStorageAvailable(): boolean {
  try {
    return !!safeStorage && safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

/** app.isReady() that also works where the electron module is mocked/stubbed. */
function isAppReady(): boolean {
  try {
    return !!app && app.isReady()
  } catch {
    return false
  }
}

/**
 * Resolve whether encryption is active (TODO-014).
 *
 * The OS keychain backend (macOS Keychain / Windows CredMan / Linux libsecret) is
 * only initialized after Electron's 'ready' event, so:
 *  - after 'ready': evaluate once on first use and cache the answer;
 *  - before 'ready': evaluate fresh on every call WITHOUT caching — a pre-ready
 *    answer is unreliable and must never stick.
 */
function resolveEncryptionActive(): boolean {
  if (!isAppReady()) return safeStorageAvailable()
  if (encryptionActive === null) {
    encryptionActive = safeStorageAvailable()
    L_info('secretStore', `[secretStore] secret-storage availability resolved after ready: encryptionActive=${encryptionActive}`)
  }
  return encryptionActive
}

/** Reflect a write-path outcome into the status; pre-ready results must not stick. */
function setEncryptionActive(active: boolean): void {
  if (isAppReady()) encryptionActive = active
}

/**
 * Query secret-storage health for the UI.
 *  - encryptionActive: false means secrets are (or would be) stored plaintext.
 *  - decryptFailed: a ciphertext value could NOT be decrypted (keychain missing/
 *       crashed/moved host) — the user's existing secret is currently unrecoverable.
 */
export function getSecretStorageStatus(): { encryptionActive: boolean; decryptFailed: boolean } {
  return { encryptionActive: resolveEncryptionActive(), decryptFailed }
}

/**
 * Encrypt a plaintext string. Returns a prefixed ciphertext.
 *
 * FALLBACK (no OS keychain): safeStorage is unavailable (e.g. headless test,
 * Linux without libsecret, CI). We CANNOT encrypt, so the value is stored in
 * plaintext. This is an explicit, loudly-logged insecure path — NOT silent, and
 * `encryptionActive` is set false so the UI can warn the user. We still persist
 * the value (refusing would lose the user's config); callers must surface the
 * warning. On Linux, install `libsecret` (or `gnome-keyring`) so encryption is on.
 */
export function encryptSecret(plain: string): string {
  if (!safeStorageAvailable()) {
    setEncryptionActive(false)
    L_error(
      'secretStore',
      '[secretStore] ⚠️ SECURITY: safeStorage unavailable — secret will be stored in PLAINTEXT. ' +
      'Ensure an OS keychain is present (macOS Keychain / Windows Credential Manager / Linux libsecret).',
    )
    return plain
  }
  setEncryptionActive(true)
  try {
    const buf = safeStorage.encryptString(plain)
    return CIPHER_PREFIX + buf.toString('base64')
  } catch (e: any) {
    setEncryptionActive(false)
    L_error('secretStore', `[secretStore] ⚠️ SECURITY: encryption failed — storing secret in PLAINTEXT: ${e?.message ?? e}`)
    return plain
  }
}

/**
 * Decrypt a stored value. Handles ciphertext, legacy plaintext, and fallback plaintext.
 * Sets `decryptFailed` (surfaced to UI) when a ciphertext value cannot be decrypted,
 * so the user knows their stored secret is currently unrecoverable — not silent.
 */
export function decryptSecret(stored: string | null): string | null {
  if (stored == null) return null
  if (!stored.startsWith(CIPHER_PREFIX)) {
    // Legacy plaintext (or fallback plaintext) — return as-is.
    return stored
  }
  if (!safeStorageAvailable()) {
    decryptFailed = true
    L_error('secretStore', '[secretStore] ⚠️ SECURITY: safeStorage unavailable — cannot decrypt stored secret. The saved key is currently unrecoverable; re-enter it.')
    return null
  }
  try {
    const buf = Buffer.from(stored.slice(CIPHER_PREFIX.length), 'base64')
    return safeStorage.decryptString(buf)
  } catch (e: any) {
    decryptFailed = true
    L_error('secretStore', `[secretStore] ⚠️ SECURITY: decrypt failed — saved secret unrecoverable: ${e?.message ?? e}`)
    return null
  }
}

export function isSecretKey(key: string): boolean {
  return SECRET_KEYS.has(key)
}
