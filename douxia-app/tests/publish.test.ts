/**
 * Handbook §8 regression pin — 门禁 (plan T9).
 *
 * Matrix row: 未配置时 no-op 放行；启用时无签名/CRL 命中拒绝发布；
 * GUI/CLI/core 三通道一致.
 *
 * Layers pinned here:
 *  - runtime: the `licenseGate` primitive — unprovisioned/E2E fail-open double
 *    branch, provisioned fail-closed (none / unverified signature / revoked
 *    CRL verdict all rejected);
 *  - wiring: the GUI IPC layer and the CLI diagnostic derive their verdicts
 *    from the SAME module (`lianxia/licensing`), so all three channels agree
 *    with the core's persisted state by construction (a CLI runtime snapshot
 *    completes the triangle; `lianxia-status-wiring.test.ts` pins the
 *    status-read path).
 */
import { mkdtempSync, rmSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { beforeAll, afterAll, describe, it, expect, beforeEach, vi } from 'vitest'
import {
  LIANXIA_SETTING_LICENSE,
  currentLicenseView,
  licenseGate,
  type CachedLicense,
} from '../src/main/lianxia/licensing'
import type { CliIo } from '../src/cli/output'

vi.mock('../src/main/database', () => ({
  getSetting: vi.fn((key: string) => (globalThis as any).__pubSettings?.get(key) ?? null),
}))

import * as licenseCmd from '../src/cli/commands/license'

const DUMMY_KEY = 'ab'.repeat(32)
let tmpDir: string
const realDefaultsPath = process.env.LIANXIA_DEFAULTS_PATH
const realE2E = process.env.DOUXIA_E2E

beforeAll(() => {
  tmpDir = mkdtempSync(join(tmpdir(), 'douxia-publish-'))
  writeFileSync(
    join(tmpDir, 'provisioned.json'),
    JSON.stringify({ baseUrl: 'https://fake.example/api/v1', appId: 'app-pub-1', publicKeyHex: DUMMY_KEY, enabled: true, appSlug: 'douxia' }),
  )
  writeFileSync(
    join(tmpDir, 'inert.json'),
    JSON.stringify({ baseUrl: 'https://fake.example/api/v1', appId: 'app-pub-1', publicKeyHex: DUMMY_KEY, enabled: false, appSlug: 'douxia' }),
  )
  process.env.LIANXIA_DEFAULTS_PATH = join(tmpDir, 'provisioned.json')
  delete process.env.DOUXIA_E2E
})

afterAll(() => {
  if (realDefaultsPath === undefined) delete process.env.LIANXIA_DEFAULTS_PATH
  else process.env.LIANXIA_DEFAULTS_PATH = realDefaultsPath
  if (realE2E === undefined) delete process.env.DOUXIA_E2E
  else process.env.DOUXIA_E2E = realE2E
  rmSync(tmpDir, { recursive: true, force: true })
})

class StubSettings {
  map = new Map<string, string>()
  get(key: string): string | null {
    return this.map.has(key) ? this.map.get(key)! : null
  }
  set(key: string, value: string): void {
    this.map.set(key, value)
  }
}

function settingsWith(over: Partial<CachedLicense['result']>, verified = true): StubSettings {
  const settings = new StubSettings()
  const cached: CachedLicense = {
    result: { license_id: 'lic-p', status: 'trial', trial_expires_at: '2099-01-01T00:00:00Z', ...over },
    verified,
    checked_at: new Date().toISOString(),
  }
  settings.set(LIANXIA_SETTING_LICENSE, JSON.stringify(cached))
  return settings
}

describe('license gate — the one enforcement primitive (handbook §8 门禁)', () => {
  beforeEach(() => {
    delete process.env.DOUXIA_E2E
    process.env.LIANXIA_DEFAULTS_PATH = join(tmpDir, 'provisioned.json')
    ;(globalThis as any).__pubSettings = undefined
  })

  it('unconfigured (inert integration) is a no-op pass: allowed, never enforced', () => {
    process.env.LIANXIA_DEFAULTS_PATH = join(tmpDir, 'inert.json')
    const gate = licenseGate(settingsWith({ status: 'revoked' })) // even a revoked cache cannot enforce
    expect(gate).toEqual({ allowed: true, enforced: false, reason: null })
  })

  it('E2E mode is a no-op pass even when provisioned (fail-open branch pinned)', () => {
    process.env.DOUXIA_E2E = '1'
    expect(licenseGate(new StubSettings())).toEqual({ allowed: true, enforced: false, reason: null })
  })

  it('provisioned + no license at all (none) is rejected — fail-closed', () => {
    const gate = licenseGate(new StubSettings())
    expect(gate.allowed).toBe(false)
    expect(gate.enforced).toBe(true)
    expect(gate.reason).toBeTruthy()
  })

  it('provisioned + unverified signature is rejected (无签名拒绝)', () => {
    const gate = licenseGate(settingsWith({ status: 'trial' }, false))
    expect(gate.allowed).toBe(false)
    expect(gate.enforced).toBe(true)
  })

  it('provisioned + CRL revocation hit is rejected (CRL 命中拒绝)', () => {
    const gate = licenseGate(settingsWith({ status: 'revoked' }))
    expect(gate.allowed).toBe(false)
    expect(gate.enforced).toBe(true)
    expect(currentLicenseView(settingsWith({ status: 'revoked' })).revoked).toBe(true)
  })

  it('provisioned + valid trial/active is allowed and enforced', () => {
    expect(licenseGate(settingsWith({ status: 'trial' }))).toEqual({ allowed: true, enforced: true, reason: null })
    expect(licenseGate(settingsWith({ status: 'active' }))).toEqual({ allowed: true, enforced: true, reason: null })
  })
})

describe('GUI / CLI / core three-channel consistency (handbook §8 门禁)', () => {
  it('core: view and gate derive from the SAME cached snapshot', () => {
    const settings = settingsWith({ status: 'revoked' })
    const view = currentLicenseView(settings)
    const gate = licenseGate(settings)
    // The gate is the string form of the view's verdict — not an independent read.
    expect(gate.allowed).toBe(view.allowed)
    expect(gate.reason).toBe(view.allowed ? null : view.reason)
  })

  it('CLI: the diagnostic prints the SAME gate the GUI computes from the same settings', async () => {
    ;(globalThis as any).__pubSettings = settingsWith({ status: 'trial' })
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
    const args = { command: 'license', action: 'status', flags: {}, positionals: [] } as never
    const code = await licenseCmd.run(args, io, true)
    const envelope = JSON.parse(io.outText)
    expect(code).toBe(0)
    expect(envelope.data.gate).toEqual(licenseGate((globalThis as any).__pubSettings))
    expect(envelope.data.view).toEqual(currentLicenseView((globalThis as any).__pubSettings))
  })

  it('wiring: the GUI gate sites and the CLI status read all import the shared primitive', () => {
    const appRoot = join(__dirname, '..')
    const ipc = readFileSync(join(appRoot, 'src/main/ipc.ts'), 'utf8')
    // Every gated IPC entry uses the one primitive (11 call sites at pin time).
    const gateSites = ipc.match(/coreFeatureBlockReason\(\{ get: getSetting/g) ?? []
    expect(gateSites.length).toBeGreaterThanOrEqual(11)
    // The GUI status handler serves the same offline view module (the lianxia
    // barrel re-exports it from lianxia/licensing — one implementation).
    expect(ipc).toMatch(/import \{[^}]*currentLicenseView[^}]*\} from '\.\/lianxia'/s)
    // The CLI status command reads the same module (no parallel implementation).
    const cli = readFileSync(join(appRoot, 'src/cli/commands/license.ts'), 'utf8')
    expect(cli).toMatch(/import \{ currentLicenseView, licenseGate[^}]*\} from '\.\.\/\.\.\/main\/lianxia\/licensing'/)
  })
})
