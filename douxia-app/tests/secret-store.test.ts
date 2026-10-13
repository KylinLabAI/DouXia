import { describe, it, expect, vi, beforeEach } from 'vitest'

// TODO-014 regression: `encryptionActive` used to be evaluated at module load
// (before Electron's 'ready' event), when the OS keychain backend is not yet
// initialized and isEncryptionAvailable() always answers false — so every cold
// start on a healthy host showed the "plaintext storage" warning.
//
// These tests mock `electron` so the pre-ready → ready transition can be
// simulated deterministically on any platform.
const h = vi.hoisted(() => ({
  isReady: vi.fn(() => false),
  isEncryptionAvailable: vi.fn(() => false),
  encryptString: vi.fn(),
  errorLog: vi.fn(),
  infoLog: vi.fn()
}))

vi.mock('electron', () => ({
  app: { isReady: h.isReady },
  safeStorage: {
    isEncryptionAvailable: h.isEncryptionAvailable,
    encryptString: h.encryptString
  }
}))

vi.mock('../src/shared/logger', () => ({
  error: h.errorLog,
  info: h.infoLog
}))

/** Re-import secretStore with fresh module state (mocks stay in place). */
async function importFresh() {
  vi.resetModules()
  return await import('../src/main/secretStore')
}

beforeEach(() => {
  // Default: module imported BEFORE ready, keychain not yet available —
  // exactly the app's real import chain (index.ts → database.ts → secretStore.ts).
  h.isReady.mockReturnValue(false)
  h.isEncryptionAvailable.mockReturnValue(false)
  h.errorLog.mockClear()
  h.infoLog.mockClear()
})

describe('secretStore availability lifecycle (TODO-014)', () => {
  it('reports active after ready on a healthy host even though the module was imported pre-ready', async () => {
    const m = await importFresh()

    // Pre-ready the answer is unreliable; plaintext fallback applies.
    expect(m.getSecretStorageStatus().encryptionActive).toBe(false)

    // App becomes ready; the OS keychain is now available (macOS Keychain /
    // Windows CredMan / Linux libsecret). The old code had cached `false` at
    // import time and kept reporting it forever — the false positive.
    h.isReady.mockReturnValue(true)
    h.isEncryptionAvailable.mockReturnValue(true)

    expect(m.getSecretStorageStatus().encryptionActive).toBe(true)
  })

  it('does not let a pre-ready plaintext fallback stick after ready', async () => {
    const m = await importFresh()

    // A pre-ready write falls back to plaintext (unchanged behaviour)…
    expect(m.encryptSecret('sk-test')).toBe('sk-test')

    // …but it must not poison the post-ready status.
    h.isReady.mockReturnValue(true)
    h.isEncryptionAvailable.mockReturnValue(true)

    expect(m.getSecretStorageStatus().encryptionActive).toBe(true)
  })

  it('still degrades to plaintext with a SECURITY error when no keychain exists after ready', async () => {
    const m = await importFresh()

    h.isReady.mockReturnValue(true)
    h.isEncryptionAvailable.mockReturnValue(false)

    // Real degradation must remain loud, never silent.
    expect(m.getSecretStorageStatus().encryptionActive).toBe(false)
    expect(m.encryptSecret('sk-plain')).toBe('sk-plain')
    expect(h.errorLog).toHaveBeenCalledTimes(1)
    expect(String(h.errorLog.mock.calls[0][1])).toContain('SECURITY')
    expect(m.getSecretStorageStatus().encryptionActive).toBe(false)
  })

  it('encrypts to enc:: ciphertext and reports active once ready with a keychain', async () => {
    const m = await importFresh()

    h.isReady.mockReturnValue(true)
    h.isEncryptionAvailable.mockReturnValue(true)
    h.encryptString.mockImplementation(() => Buffer.from('cipher-bytes'))

    const cipher = m.encryptSecret('sk-live')
    expect(cipher.startsWith('enc::')).toBe(true)
    expect(cipher).not.toContain('sk-live')
    expect(m.getSecretStorageStatus().encryptionActive).toBe(true)
  })

  it('keeps decrypt semantics untouched: legacy plaintext returns as-is, decryptFailed stays false', async () => {
    const m = await importFresh()

    h.isReady.mockReturnValue(true)
    h.isEncryptionAvailable.mockReturnValue(true)

    expect(m.decryptSecret('legacy-plain-value')).toBe('legacy-plain-value')
    expect(m.getSecretStorageStatus()).toEqual({ encryptionActive: true, decryptFailed: false })
  })
})
