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
 *
 * SECURITY NOTE: when the fallback path is active, getAllSettings() still returns a
 * masked value to the renderer, but the on-disk DB row is plaintext. Production
 * deployments on Linux MUST ship libsecret (or gnome-keyring) so encryption is on.
 */

import { safeStorage } from 'electron'

/** Keys whose values must be encrypted at rest. */
export const SECRET_KEYS = new Set<string>([
  'ai_api_key', // AI provider API key (doubao/qwen/deepseek/openai/anthropic)
  // Add vendor tokens/cookies here as they are persisted, e.g.:
  // 'vendor_gpt_token', 'vendor_deepseek_token',
])

/** Prefix marker for ciphertext so we can distinguish it from plaintext on read. */
const CIPHER_PREFIX = 'enc::'

function safeStorageAvailable(): boolean {
  try {
    return !!safeStorage && safeStorage.isEncryptionAvailable()
  } catch {
    return false
  }
}

/**
 * Encrypt a plaintext string. Returns a prefixed ciphertext.
 *
 * FALLBACK (no OS keychain): safeStorage is unavailable (e.g. headless test,
 * Linux without libsecret, CI). We CANNOT encrypt, so the value is stored in
 * plaintext. This is an explicit, loudly-logged insecure path — NOT silent.
 * Callers in production must ensure the host provides a keychain; on Linux,
 * install `libsecret` (or `gnome-keyring`) so safeStorage.isEncryptionAvailable()
 * returns true.
 */
export function encryptSecret(plain: string): string {
  if (!safeStorageAvailable()) {
    console.error(
      '[secretStore] ⚠️ SECURITY: safeStorage unavailable — secret will be stored in PLAINTEXT. ' +
      'Ensure an OS keychain is present (macOS Keychain / Windows Credential Manager / Linux libsecret).',
    )
    return plain
  }
  try {
    const buf = safeStorage.encryptString(plain)
    return CIPHER_PREFIX + buf.toString('base64')
  } catch (e: any) {
    console.error('[secretStore] ⚠️ SECURITY: encryption failed — storing secret in PLAINTEXT:', e?.message)
    return plain
  }
}

/** Decrypt a stored value. Handles ciphertext, legacy plaintext, and fallback plaintext. */
export function decryptSecret(stored: string | null): string | null {
  if (stored == null) return null
  if (!stored.startsWith(CIPHER_PREFIX)) {
    // Legacy plaintext (or fallback plaintext) — return as-is.
    return stored
  }
  if (!safeStorageAvailable()) {
    console.warn('[secretStore] safeStorage unavailable — cannot decrypt stored secret.')
    return null
  }
  try {
    const buf = Buffer.from(stored.slice(CIPHER_PREFIX.length), 'base64')
    return safeStorage.decryptString(buf)
  } catch (e: any) {
    console.warn('[secretStore] decrypt failed, returning null:', e?.message)
    return null
  }
}

export function isSecretKey(key: string): boolean {
  return SECRET_KEYS.has(key)
}
