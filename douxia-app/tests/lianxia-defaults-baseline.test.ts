import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * lianxia-defaults-baseline.test.ts — guards the single-file LianXia identity
 * baseline (app-integration handbook §2.3).
 *
 * `resources/lianxia.defaults.json` is the one carrier of the identity:
 * committed with the complete production identity (the triple is Thing 1 /
 * non-secret), shipped in packaged builds' Resources root, and read by
 * loadLianXiaConfig(). No empty-field production template is maintained.
 */

const RESOURCES = fileURLToPath(new URL('../resources/', import.meta.url))
const BAKED_PATH = join(RESOURCES, 'lianxia.defaults.json')
const REPO_ROOT = fileURLToPath(new URL('../../', import.meta.url))

const PROD_BASE_URL = 'https://cs.kylinlab.tech/api/v1'

describe('committed lianxia.defaults.json identity', () => {
  const baked = JSON.parse(readFileSync(BAKED_PATH, 'utf8')) as Record<string, unknown>

  it('carries an enabled, complete identity (dev + packaging default)', () => {
    expect(baked['enabled']).toBe(true)
    expect(baked['baseUrl']).toBe(PROD_BASE_URL)
    expect(typeof baked['appId']).toBe('string')
    expect(String(baked['appId']).length).toBeGreaterThan(0)
    expect(String(baked['publicKeyHex']).length).toBe(64)
  })

  it('is valid JSON on exactly the four baked-defaults contract fields', () => {
    expect(Object.keys(baked).sort()).toEqual(
      ['appId', 'baseUrl', 'enabled', 'publicKeyHex'].sort(),
    )
  })

  it('is not gitignored — the committed identity ships without CI secrets', () => {
    const gitignore = readFileSync(join(REPO_ROOT, '.gitignore'), 'utf8')
    expect(gitignore).not.toMatch(/^\s*douxia-app\/resources\/lianxia\.defaults\.json\s*$/m)
  })

  it('is shipped to the app resource root by electron-builder', () => {
    const builder = readFileSync(join(RESOURCES, '..', 'electron-builder.yml'), 'utf8')
    expect(builder).toMatch(/from:\s*\.\/resources\//)
    expect(builder).toMatch(/to:\s*resources\//)
    expect(builder).not.toMatch(/!\s*lianxia\.defaults/)
  })
})
