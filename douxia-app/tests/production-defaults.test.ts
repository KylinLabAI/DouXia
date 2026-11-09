import { describe, it, expect, afterEach, vi } from 'vitest'
import { mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { loadLianXiaConfig } from '../src/main/lianxia/config'

/**
 * production-defaults.test.ts — pins that the COMMITTED baked-defaults file is
 * an empty-value template (handbook L17): the repo never carries a real
 * production identity. Release pipelines inject the identity at build time via
 * the LIANXIA_BAKE_* secrets (scripts/gen-lianxia-defaults.mjs), and a packaged
 * build without them fails the bake step instead of shipping a template.
 */

const BAKED_PATH = fileURLToPath(new URL('../resources/lianxia.defaults.json', import.meta.url))

let fixtureDir: string | null = null

afterEach(() => {
  vi.unstubAllEnvs()
  if (fixtureDir) {
    rmSync(fixtureDir, { recursive: true, force: true })
    fixtureDir = null
  }
})

describe('committed lianxia.defaults.json is an empty-value template', () => {
  it('carries no identity (disabled, empty baseUrl/appId/publicKeyHex)', () => {
    const baked = JSON.parse(readFileSync(BAKED_PATH, 'utf8')) as Record<string, unknown>
    expect(baked.enabled).toBe(false)
    expect(baked.baseUrl).toBe('')
    expect(baked.appId).toBe('')
    expect(baked.publicKeyHex).toBe('')
  })

  it('documents the injection contract in its _comment field', () => {
    const baked = JSON.parse(readFileSync(BAKED_PATH, 'utf8')) as Record<string, unknown>
    expect(typeof baked._comment).toBe('string')
    expect(String(baked._comment)).toContain('LIANXIA_BAKE_')
  })

  it('resolves to an inert config when loaded as the baked defaults', () => {
    fixtureDir = mkdtempSync(join(tmpdir(), 'douxia-prod-defaults-'))
    vi.stubEnv('LIANXIA_DEFAULTS_PATH', BAKED_PATH)
    // No dev override anywhere: the template alone must keep the app inert.
    vi.stubEnv('LIANXIA_DEV_OVERRIDE_PATH', join(fixtureDir, 'absent-dev.json'))
    const cfg = loadLianXiaConfig()
    expect(cfg).toMatchObject({
      enabled: false,
      baseUrl: '',
      appId: '',
      publicKeyHex: '',
      appSlug: 'douxia',
    })
  })
})
