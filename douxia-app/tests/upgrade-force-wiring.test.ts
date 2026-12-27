/**
 * Upgrade force wiring (plan T4 / L55) — the manual-check contract.
 *
 * The SDK pinned at v0.1.15 has no force flag on `checkForUpdate`; its cache is
 * keyed on `UpgradeConfig.cachePath` (omitted = no cache). DouXia expresses
 * "manual check" as force = uncached check, and guards downgrades INSIDE
 * checkForUpdate so no renderer surface can ever see a stale version.
 * Layers pinned here:
 *   - unit: force drops cachePath / default keeps it; downgrade + equal
 *     versions are filtered to null; a genuinely newer result passes through;
 *   - static wiring: the IPC `lianxia:update-check` handler passes
 *     `{ force: true }` (manual), while the startup scheduler probe does NOT
 *     (weekly cache stays the background semantic).
 */
import { describe, it, expect, vi, beforeEach } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import type { NormalizedUpgradeResult } from '@lianxia/sdk'

const sdkCheckForUpdate = vi.fn()
// Mirror the SDK's contract (core semver): -1 | 0 | 1.
vi.mock('@lianxia/sdk', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@lianxia/sdk')>()
  return {
    ...actual,
    compareVersions: (a: string, b: string): -1 | 0 | 1 => {
      const pa = a.replace(/^v/, '').split('.').map(Number)
      const pb = b.replace(/^v/, '').split('.').map(Number)
      for (let i = 0; i < 3; i++) {
        if ((pa[i] ?? 0) !== (pb[i] ?? 0)) return (pa[i] ?? 0) < (pb[i] ?? 0) ? -1 : 1
      }
      return 0
    },
    checkForUpdate: (...args: unknown[]) => sdkCheckForUpdate(...args),
  }
})

const getSessionContext = vi.fn()
vi.mock('../src/main/lianxia/session', () => ({
  getSessionContext: (...args: unknown[]) => getSessionContext(...args),
}))

import { checkForUpdate, buildUpgradeConfig, type LianXiaConfig } from '../src/main/lianxia/upgrade'

const CFG = {
  baseUrl: 'https://fake.example/api/v1',
  appId: 'app-1',
  publicKeyHex: 'a',
  appSlug: 'douxia',
  enabled: true,
  upgradeCachePath: '/tmp/userData/lianxia-upgrade-cache-v2.json',
} as LianXiaConfig

function result(over: Partial<NormalizedUpgradeResult>): NormalizedUpgradeResult {
  return { action: 'optional', version: '9.9.9', isForceUpgrade: false, source: 'lianxia', ...over }
}

describe('checkForUpdate force semantics (T4/L55)', () => {
  beforeEach(() => {
    vi.clearAllMocks()
    getSessionContext.mockReturnValue({ client: {} })
  })

  it('force omits the weekly cache; default check keeps it', async () => {
    sdkCheckForUpdate.mockResolvedValue(result({}))
    await checkForUpdate(CFG, '1.0.0', 'darwin-x64', { force: true })
    expect(sdkCheckForUpdate.mock.calls[0][3]).toMatchObject({ cachePath: undefined })
    expect(sdkCheckForUpdate.mock.calls[0][3]).toMatchObject({ channel: 'stable' })
    await checkForUpdate(CFG, '1.0.0', 'darwin-x64')
    expect(sdkCheckForUpdate.mock.calls[1][3]).toMatchObject({ cachePath: CFG.upgradeCachePath })
  })

  it('filters a downgrade to null (stale mirror must not advertise 新版本)', async () => {
    sdkCheckForUpdate.mockResolvedValue(result({ version: '0.9.0' }))
    await expect(checkForUpdate(CFG, '1.0.0', 'darwin-x64')).resolves.toBeNull()
  })

  it('filters an equal version to null', async () => {
    sdkCheckForUpdate.mockResolvedValue(result({ version: '1.0.0' }))
    await expect(checkForUpdate(CFG, '1.0.0', 'darwin-x64')).resolves.toBeNull()
  })

  it('lets a SERVER-FORCED upgrade pass even at an equal/lower version (isForceUpgrade)', async () => {
    // The SDK normalizes forced results to action:'optional' + isForceUpgrade:
    // the server explicitly mandates them, so the downgrade guard must exempt.
    sdkCheckForUpdate.mockResolvedValue(result({ version: '1.0.0', isForceUpgrade: true }))
    await expect(checkForUpdate(CFG, '1.1.0', 'darwin-x64')).resolves.toMatchObject({ version: '1.0.0' })
    sdkCheckForUpdate.mockResolvedValue(result({ version: '0.9.0', isForceUpgrade: true }))
    await expect(checkForUpdate(CFG, '1.0.0', 'darwin-x64')).resolves.toMatchObject({ version: '0.9.0' })
  })

  it('passes a genuinely newer version through, force or not', async () => {
    sdkCheckForUpdate.mockResolvedValue(result({ version: '1.1.0' }))
    await expect(checkForUpdate(CFG, '1.0.0', 'darwin-x64', { force: true })).resolves.toMatchObject({ version: '1.1.0' })
    await expect(checkForUpdate(CFG, '1.0.0', 'darwin-x64')).resolves.toMatchObject({ version: '1.1.0' })
  })

  it('degrades to null when the integration is inert', async () => {
    getSessionContext.mockReturnValue(null)
    await expect(checkForUpdate(CFG, '1.0.0', 'darwin-x64')).resolves.toBeNull()
    expect(sdkCheckForUpdate).not.toHaveBeenCalled()
  })

  it('static: the manual IPC check forces (uncached); the startup probe does not', () => {
    const appRoot = join(__dirname, '..')
    const ipc = readFileSync(join(appRoot, 'src/main/ipc.ts'), 'utf8')
    expect(ipc).toMatch(/lianxia:update-check[\s\S]{0,600}?checkForUpdate\(cfg, app\.getVersion\(\), upgradePlatform\(\), \{ force: true \}\)/)
    const index = readFileSync(join(appRoot, 'src/main/index.ts'), 'utf8')
    // The background probe keeps the cached semantic — no force option.
    expect(index).toMatch(/checkForUpdate\(cfg, app\.getVersion\(\), upgradePlatform\(\)\)/)
  })

  it('static: buildUpgradeConfig still pins channel stable + cache path', () => {
    expect(buildUpgradeConfig(CFG)).toMatchObject({ cachePath: CFG.upgradeCachePath, channel: 'stable' })
  })
})
