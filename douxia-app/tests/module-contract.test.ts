import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(process.cwd(), '..')
const contractPath = resolve(repoRoot, 'docs/module-contract.md')

describe('native module contract (TODO-042)', () => {
  it('publishes one env-free contract for both consumed modules', () => {
    expect(existsSync(contractPath)).toBe(true)
    const contract = readFileSync(contractPath, 'utf8')
    expect(contract).toContain('kylinmask')
    expect(contract).toContain('lianxia')
    expect(contract).toContain('v0.1.0-rc4')
    expect(contract).toContain('v0.1.0')
    expect(contract).not.toMatch(/export\s+KYLINMASK_(?:DIR|LIB_DIR)\s*=/)
  })

  it('does not read module locations from the environment', () => {
    const files = [
      'scripts/build.py',
      'scripts/pull-kylinmask.py',
      'douxia-app/src/shared/logger.ts',
      'douxia-app/package.json',
      'douxia-app/electron-builder.yml',
    ]
    for (const rel of files) {
      const text = readFileSync(resolve(repoRoot, rel), 'utf8')
      expect(text).not.toMatch(/KYLINMASK_DIR|KYLINMASK_LIB_DIR/)
    }
  })

  it('packages the native addon from the app-owned bundle', () => {
    const pkg = JSON.parse(
      readFileSync(resolve(repoRoot, 'douxia-app/package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> }
    expect(pkg.dependencies['@kylinlab/kylinmask']).toBe('file:vendor/kylinmask/ts')
    const builder = readFileSync(
      resolve(repoRoot, 'douxia-app/electron-builder.yml'),
      'utf8',
    )
    expect(builder).toContain('asarUnpack:')
    expect(builder).toContain('node_modules/@kylinlab/kylinmask/**')
  })
})
