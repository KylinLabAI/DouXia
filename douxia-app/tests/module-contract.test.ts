import { execFileSync } from 'node:child_process'
import { existsSync, readFileSync } from 'node:fs'
import { resolve } from 'node:path'
import { describe, expect, it } from 'vitest'

const repoRoot = resolve(process.cwd(), '..')
const contractPath = resolve(repoRoot, 'docs/engineering/module-contract.md')

describe('native module contract (TODO-042)', () => {
  it('publishes one env-free contract for both consumed modules', () => {
    expect(existsSync(contractPath)).toBe(true)
    const contract = readFileSync(contractPath, 'utf8')
    expect(contract).toContain('kylinmask')
    expect(contract).toContain('lianxia')
    expect(contract).toContain('v0.1.6')
    expect(contract).toContain('v0.1.15')
    expect(contract).not.toMatch(/export\s+KYLINMASK_(?:DIR|LIB_DIR)\s*=/)
  })

  it('does not assign module locations anywhere in tracked files', () => {
    const tracked = execFileSync('git', ['-C', repoRoot, 'ls-files', '-z'], { encoding: 'utf8' })
      .split('\0')
      .filter(Boolean)
    const exempt = new Set(['docs/engineering/module-contract.md', 'douxia-app/tests/module-contract.test.ts'])
    const binary = /\.(png|ico|icns|jpe?g|gif|zip|node|dll|dylib|so|bin|woff2?)$/i
    const forbidden = /KYLINMASK_DIR\s*=|KYLINMASK_LIB_DIR\s*=|LIANXIA_LIB\s*=|LD_LIBRARY_PATH\s*=|DYLD_LIBRARY_PATH\s*=|DOUXIA_LIB\s*=/
    for (const rel of tracked) {
      if (exempt.has(rel) || binary.test(rel)) continue
      const path = resolve(repoRoot, rel)
      if (!existsSync(path)) continue // unstaged deletion in the working tree
      const text = readFileSync(path, 'utf8')
      expect(text, rel).not.toMatch(forbidden)
    }
  })

  it('packages the native addon from the app-owned bundle', () => {
    const pkg = JSON.parse(
      readFileSync(resolve(repoRoot, 'douxia-app/package.json'), 'utf8'),
    ) as { dependencies: Record<string, string> }
    expect(pkg.dependencies['@kylinlab/kylinmask']).toBeUndefined()
    expect(pkg.dependencies['koffi']).toBeDefined()
    const builder = readFileSync(
      resolve(repoRoot, 'douxia-app/electron-builder.yml'),
      'utf8',
    )
    expect(builder).toContain('asarUnpack:')
    expect(builder).toContain("  - '**/*'")
    expect(builder).toContain('vendor/kylinmask/ts/native/')
    expect(builder).toContain('node_modules/@lianxia/sdk/**')
  })
})
