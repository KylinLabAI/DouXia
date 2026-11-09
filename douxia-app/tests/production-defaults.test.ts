import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * production-defaults.test.ts — guards the FaXia-style two-file identity model:
 *
 *  - `resources/lianxia.defaults.json` carries the COMMITTED production
 *    identity (enabled, full triple). It is the default for dev runs and
 *    packaging; release pipelines may re-bake it from CI secrets.
 *  - `resources/lianxia.defaults.production.json` is the COMMITTED production
 *    template: baseUrl prefilled, appId/publicKeyHex EMPTY — they are
 *    non-secret but app-specific and injected at build/release time
 *    (scripts/gen-lianxia-defaults.mjs; CI secrets LIANXIA_* / LIANXIA_BAKE_*).
 *    These tests keep the template honest: the production shape is present and
 *    no appId/key value leaks into the TEMPLATE.
 */

const RESOURCES = fileURLToPath(new URL('../resources/', import.meta.url))
const TEMPLATE_PATH = join(RESOURCES, 'lianxia.defaults.production.json')
const BAKED_PATH = join(RESOURCES, 'lianxia.defaults.json')

const PROD_BASE_URL = 'https://cs.kylinlab.tech/api/v1'

describe('lianxia.defaults.production.json template', () => {
  const tpl = JSON.parse(readFileSync(TEMPLATE_PATH, 'utf8')) as Record<string, unknown>

  it('carries the production identity shape', () => {
    expect(tpl['enabled']).toBe(true)
    expect(tpl['baseUrl']).toBe(PROD_BASE_URL)
  })

  it('commits NO app-specific values — appId/publicKeyHex stay empty placeholders', () => {
    // Non-secret but app-specific: injected at build/release time, never baked
    // into the tracked template (secret-propagation contract — config layering
    // §3.2: Thing 1 vs Thing 2).
    expect(tpl['appId']).toBe('')
    expect(tpl['publicKeyHex']).toBe('')
  })

  it('parses as valid JSON matching the baked-defaults schema fields', () => {
    expect(Object.keys(tpl).sort()).toEqual(
      ['appId', 'baseUrl', 'enabled', 'publicKeyHex'].sort(),
    )
  })
})

describe('committed lianxia.defaults.json identity', () => {
  const baked = JSON.parse(readFileSync(BAKED_PATH, 'utf8')) as Record<string, unknown>

  it('carries an enabled, complete identity (dev + packaging default)', () => {
    expect(baked['enabled']).toBe(true)
    expect(baked['baseUrl']).toBe(PROD_BASE_URL)
    expect(typeof baked['appId']).toBe('string')
    expect(String(baked['appId']).length).toBeGreaterThan(0)
    expect(String(baked['publicKeyHex']).length).toBe(64)
  })

  it('is valid JSON on exactly the baked-defaults schema fields', () => {
    expect(Object.keys(baked).sort()).toEqual(
      ['appId', 'baseUrl', 'enabled', 'publicKeyHex'].sort(),
    )
  })
})
