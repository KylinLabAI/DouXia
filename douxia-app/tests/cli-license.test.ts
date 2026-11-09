/**
 * `douxia license status` — read-only diagnostic command.
 *
 * The GUI computes its license view + gate through src/main/lianxia/licensing
 * on the settings table; the CLI command must produce the SAME snapshot from
 * the same module. The database module is mocked (better-sqlite3 is compiled
 * for the Electron ABI, so vitest cannot open it) with a stub settings table —
 * the consistency assertions below pin that CLI and GUI derive identical
 * view/gate from identical settings.
 */
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, afterAll, describe, it, expect, beforeEach, vi } from 'vitest'
import { LIANXIA_SETTING_LICENSE, currentLicenseView, licenseGate, type CachedLicense } from '../src/main/lianxia/licensing'
import type { CliIo } from '../src/cli/output'

vi.mock('../src/main/database', () => ({
  getSetting: vi.fn((key: string) => (globalThis as any).__licSettings?.get(key) ?? null),
}))

import * as licenseCmd from '../src/cli/commands/license'

// Pin provisioning explicitly (never depend on the cwd walk-up finding the
// repo's resources file): provisioned fixture, same shape as the licensing
// suite's. Dummy 64-hex key — the SDK validates the schema only.
const DUMMY_KEY = 'ab'.repeat(32)
let tmpDir: string
const realDefaultsPath = process.env.LIANXIA_DEFAULTS_PATH

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'douxia-cli-license-'))
  writeFileSync(
    join(tmpDir, 'defaults.json'),
    JSON.stringify({ baseUrl: 'https://fake.example/api/v1', appId: 'app-cli-1', publicKeyHex: DUMMY_KEY, enabled: true, appSlug: 'douxia' }),
  )
  process.env.LIANXIA_DEFAULTS_PATH = join(tmpDir, 'defaults.json')
})

afterAll(() => {
  if (realDefaultsPath === undefined) delete process.env.LIANXIA_DEFAULTS_PATH
  else process.env.LIANXIA_DEFAULTS_PATH = realDefaultsPath
  rmSync(tmpDir, { recursive: true, force: true })
})

function memoryIo(): CliIo & { outText: string; errText: string } {
  const io = {
    outText: '',
    errText: '',
    out(t: string) {
      this.outText += t + '\n'
    },
    err(t: string) {
      this.errText += t + '\n'
    },
  } as CliIo & { outText: string; errText: string }
  return io
}

function stubSettingsWith(cached: CachedLicense | null): void {
  ;(globalThis as any).__licSettings = {
    get: (key: string) => (key === LIANXIA_SETTING_LICENSE && cached ? JSON.stringify(cached) : null),
  }
}

describe('douxia license status (CLI diagnostic)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    delete process.env.DOUXIA_E2E
    ;(globalThis as any).__licSettings = undefined
  })

  const args = { command: 'license', action: 'status', flags: {}, positionals: [] } as never

  it('prints the same view and gate the GUI would compute from the same settings', async () => {
    stubSettingsWith({
      result: { license_id: 'lic-1', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z', remaining_days: 30 },
      verified: true,
      checked_at: new Date().toISOString(),
    })
    const io = memoryIo()
    const code = await licenseCmd.run(args, io, true)
    const envelope = JSON.parse(io.outText)
    expect(code).toBe(0)
    expect(envelope.ok).toBe(true)
    expect(envelope.command).toBe('license.status')
    expect(envelope.data.view.status).toBe('trial')
    expect(envelope.data.gate).toEqual(licenseGate({ get: (k: string) => (globalThis as any).__licSettings.get(k) }))
    // Same snapshot as the GUI path, derived from the same settings:
    expect(envelope.data.view).toEqual(currentLicenseView({ get: (k: string) => (globalThis as any).__licSettings.get(k) }))
  })

  it('exits 3 when the gate blocks (license lapsed) and still prints the snapshot', async () => {
    stubSettingsWith({
      result: { license_id: 'lic-1', status: 'expired', trial_expires_at: '2020-01-01T00:00:00Z' },
      verified: true,
      checked_at: new Date().toISOString(),
    })
    const io = memoryIo()
    const code = await licenseCmd.run(args, io, false)
    expect(code).toBe(3)
    expect(io.outText).toContain('gate: allowed=false')
    expect(io.errText).toContain('LICENSE_GATE')
  })

  it('uses the failure envelope (ok:false + LICENSE_GATE) in --json mode when blocked', async () => {
    stubSettingsWith({
      result: { license_id: 'lic-1', status: 'expired', trial_expires_at: '2020-01-01T00:00:00Z' },
      verified: true,
      checked_at: new Date().toISOString(),
    })
    const io = memoryIo()
    await licenseCmd.run(args, io, true)
    const envelope = JSON.parse(io.outText)
    expect(envelope.ok).toBe(false)
    expect(envelope.error.code).toBe('LICENSE_GATE')
    expect(envelope.data.gate.allowed).toBe(false)
  })
})
