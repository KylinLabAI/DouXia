/**
 * Handbook §8 regression pin — status wiring (plan T9).
 *
 * Matrix row 门禁, status half: GUI / CLI / core read ONE license snapshot.
 * The offline read (`currentLicenseView`) and the gate (`licenseGate`) are
 * derived from the same cached blob in `lianxia/licensing`; this pin asserts
 * every surface serves that module instead of a parallel implementation:
 *   - preload exposes `licenseStatus` → the `lianxia:license-status` channel;
 *   - the IPC handler answers with `currentLicenseView(store)` + E2E short
 *     circuit, and activation goes through `activateLicense`;
 *   - the CLI `license status` command imports the same two functions.
 */
import { describe, it, expect, beforeAll, afterAll } from 'vitest'
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

const appRoot = join(__dirname, '..')

function read(rel: string): string {
  return readFileSync(join(appRoot, rel), 'utf8')
}

// The gate's provisioned-ness comes from the config file: pin a provisioned
// fixture so the consistency test exercises the enforced branch (the repo's
// committed file carries the production identity (handbook §2.3 single-file
// baseline); these tests pin fixtures via LIANXIA_DEFAULTS_PATH so the
// committed value never leaks in).
const DUMMY_KEY = 'ab'.repeat(32)
let tmpDir: string
const realDefaultsPath = process.env.LIANXIA_DEFAULTS_PATH
const realE2E = process.env.DOUXIA_E2E

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'douxia-status-wiring-'))
  writeFileSync(
    join(tmpDir, 'defaults.json'),
    JSON.stringify({ baseUrl: 'https://fake.example/api/v1', appId: 'app-wire-1', publicKeyHex: DUMMY_KEY, enabled: true, appSlug: 'douxia' }),
  )
  process.env.LIANXIA_DEFAULTS_PATH = join(tmpDir, 'defaults.json')
  delete process.env.DOUXIA_E2E
})

afterAll(() => {
  if (realDefaultsPath === undefined) delete process.env.LIANXIA_DEFAULTS_PATH
  else process.env.LIANXIA_DEFAULTS_PATH = realDefaultsPath
  if (realE2E === undefined) delete process.env.DOUXIA_E2E
  else process.env.DOUXIA_E2E = realE2E
  rmSync(tmpDir, { recursive: true, force: true })
})

describe('license status wiring (handbook §8 门禁 — one snapshot, three channels)', () => {
  it('preload exposes licenseStatus over the lianxia:license-status channel', () => {
    const preload = read('src/preload/index.ts')
    expect(preload).toMatch(/licenseStatus:\s*\(\)\s*=>\s*ipcRenderer\.invoke\('lianxia:license-status'\)/)
    expect(preload).toMatch(/licenseActivate:\s*\(keyCode: string\)\s*=>\s*ipcRenderer\.invoke\('lianxia:license-activate', keyCode\)/)
  })

  it('the IPC status handler serves currentLicenseView (offline snapshot), never a parallel read', () => {
    const ipc = read('src/main/ipc.ts')
    expect(ipc).toMatch(
      /ipcMain\.handle\('lianxia:license-status'[\s\S]{0,400}?ok\(currentLicenseView\(licensingStore\)\)/,
    )
    // Activation is delegated to the licensing module (cache + downgrade guard inside).
    expect(ipc).toMatch(
      /ipcMain\.handle\('lianxia:license-activate'[\s\S]{0,400}?activateLicense\(/,
    )
  })

  it('the E2E short-circuit serves the same offline view (no network in automated runs)', () => {
    const ipc = read('src/main/ipc.ts')
    expect(ipc).toMatch(
      /lianxia:license-refresh[\s\S]{0,600}?process\.env\.DOUXIA_E2E === '1'\) return ok\(currentLicenseView\(licensingStore\)\)/,
    )
  })

  it('the CLI diagnostic derives view + gate from the same licensing module', () => {
    const cli = read('src/cli/commands/license.ts')
    expect(cli).toMatch(/from '\.\.\/\.\.\/main\/lianxia\/licensing'/)
    expect(cli).toContain('currentLicenseView(settings)')
    expect(cli).toContain('licenseGate(settings)')
  })

  it('view and gate stay consistent for the same cached blob (core semantic)', async () => {
    const { currentLicenseView, licenseGate, LIANXIA_SETTING_LICENSE } = await import('../src/main/lianxia/licensing')
    const store = {
      map: new Map<string, string>(),
      get(key: string): string | null {
        return this.map.get(key) ?? null
      },
      set(key: string, value: string): void {
        this.map.set(key, value)
      },
    }
    store.map.set(
      LIANXIA_SETTING_LICENSE,
      JSON.stringify({
        result: { license_id: 'lic-w', status: 'revoked' },
        verified: true,
        checked_at: new Date().toISOString(),
      }),
    )
    const view = currentLicenseView(store)
    const gate = licenseGate(store)
    expect(view.status).toBe('revoked')
    expect(view.allowed).toBe(false)
    expect(gate).toEqual({ allowed: false, enforced: true, reason: view.reason })
  })
})
