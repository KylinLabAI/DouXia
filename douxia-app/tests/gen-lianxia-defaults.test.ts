import { describe, it, expect, afterAll } from 'vitest'
import { spawnSync } from 'node:child_process'
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { fileURLToPath } from 'node:url'

/**
 * gen-lianxia-defaults.test.ts — the four bake modes of the identity bake
 * script, exercised by spawning node on a TEMP REPLICA of the script (the
 * replica's ROOT/OUT land in the system temp folder, never the repo tree):
 *
 *   mode 1  env set            → write the full triple (enabled: true)
 *   mode 2  no env, file exists → keep it (idempotent)
 *   mode 3  no env, no file    → empty placeholder (disabled)
 *   packaging gate              → LIANXIA_BAKE_REQUIRE_IDENTITY=1 exits 3
 *                                 when the final file carries no identity
 *
 * The single committed repo file carries the production identity (handbook §2.3
 * single-file baseline); release pipelines inject the real identity via
 * LIANXIA_BAKE_* CI secrets (legacy LIANXIA_* names stay as a fallback).
 */

const SOURCE_SCRIPT = fileURLToPath(new URL('../../scripts/gen-lianxia-defaults.mjs', import.meta.url))
const KEY = 'ab'.repeat(32)
const PROD_URL = 'https://prod.example/api/v1'

const replicaRoot = mkdtempSync(join(tmpdir(), 'douxia-gen-lianxia-'))
const SCRIPT_PATH = join(replicaRoot, 'scripts', 'gen-lianxia-defaults.mjs')
const OUT_PATH = join(replicaRoot, 'douxia-app', 'resources', 'lianxia.defaults.json')

// Replica layout: the script derives ROOT = <script>/.. and
// OUT = ROOT/douxia-app/resources/lianxia.defaults.json.
mkdirSync(join(replicaRoot, 'scripts'), { recursive: true })
cpSync(SOURCE_SCRIPT, SCRIPT_PATH)
mkdirSync(join(replicaRoot, 'douxia-app', 'resources'), { recursive: true })

afterAll(() => {
  rmSync(replicaRoot, { recursive: true, force: true })
})

/** Spawn the replica with a scrubbed env (no inherited LIANXIA_*) + extras. */
function runScript(extra: Record<string, string>): { status: number; stdout: string; stderr: string } {
  const env: Record<string, string> = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v !== undefined && !k.startsWith('LIANXIA')) env[k] = v
  }
  const res = spawnSync(process.execPath, [SCRIPT_PATH], { env: { ...env, ...extra }, encoding: 'utf8' })
  return { status: res.status ?? -1, stdout: res.stdout ?? '', stderr: res.stderr ?? '' }
}

function readOut(): Record<string, unknown> {
  return JSON.parse(readFileSync(OUT_PATH, 'utf8')) as Record<string, unknown>
}

describe('gen-lianxia-defaults.mjs modes', () => {
  it('mode 1: LIANXIA_BAKE_* env writes the full enabled triple', () => {
    const res = runScript({
      LIANXIA_BAKE_BASE_URL: PROD_URL,
      LIANXIA_BAKE_APP_ID: 'prod-app',
      LIANXIA_BAKE_PUBLIC_KEY_HEX: KEY,
    })
    expect(res.status).toBe(0)
    expect(readOut()).toMatchObject({ enabled: true, baseUrl: PROD_URL, appId: 'prod-app', publicKeyHex: KEY })
  })

  it('mode 1: legacy LIANXIA_* names still work; BAKE_ names win on conflict', () => {
    let res = runScript({ LIANXIA_BASE_URL: PROD_URL, LIANXIA_APP_ID: 'legacy-app' })
    expect(res.status).toBe(0)
    expect(readOut()).toMatchObject({ enabled: true, appId: 'legacy-app' })

    res = runScript({
      LIANXIA_BAKE_APP_ID: 'bake-app',
      LIANXIA_APP_ID: 'legacy-app',
      LIANXIA_BAKE_BASE_URL: PROD_URL,
    })
    expect(res.status).toBe(0)
    expect(readOut()).toMatchObject({ enabled: true, appId: 'bake-app' })
  })

  it('mode 1: partial env (appId without baseUrl, no file fallback) exits 1', () => {
    if (existsSync(OUT_PATH)) rmSync(OUT_PATH)
    const res = runScript({ LIANXIA_BAKE_APP_ID: 'prod-app' })
    expect(res.status).toBe(1)
    expect(existsSync(OUT_PATH)).toBe(false)
  })

  it('mode 1: loopback baseUrl is refused (exit 2)', () => {
    const res = runScript({ LIANXIA_BAKE_BASE_URL: 'http://127.0.0.1:8001/api/v1', LIANXIA_BAKE_APP_ID: 'prod-app' })
    expect(res.status).toBe(2)
  })

  it('mode 1: appId without baseUrl falls back to the existing file baseUrl', () => {
    // Simulate a committed identity with a recorded endpoint: only the appId is
    // injected, the endpoint is reused from the file.
    writeFileSync(
      OUT_PATH,
      JSON.stringify({ enabled: false, baseUrl: PROD_URL, appId: '', publicKeyHex: '' }),
      'utf8',
    )
    const res = runScript({ LIANXIA_BAKE_APP_ID: 'prod-app' })
    expect(res.status).toBe(0)
    expect(readOut()).toMatchObject({ enabled: true, baseUrl: PROD_URL, appId: 'prod-app' })
  })

  it('mode 2: no env + existing file → kept byte-identical (idempotent)', () => {
    const original = JSON.stringify({ enabled: false, baseUrl: '', appId: '', publicKeyHex: '' }, null, 2) + '\n'
    writeFileSync(OUT_PATH, original, 'utf8')
    const res = runScript({})
    expect(res.status).toBe(0)
    expect(readFileSync(OUT_PATH, 'utf8')).toBe(original)
  })

  it('mode 3: no env + no file → disabled placeholder', () => {
    if (existsSync(OUT_PATH)) rmSync(OUT_PATH)
    const res = runScript({})
    expect(res.status).toBe(0)
    expect(readOut()).toMatchObject({ enabled: false, baseUrl: '', appId: '', publicKeyHex: '' })
  })
})

describe('LIANXIA_BAKE_REQUIRE_IDENTITY packaging gate', () => {
  it('exits 3 when the kept file is a template (no identity)', () => {
    writeFileSync(
      OUT_PATH,
      JSON.stringify({ enabled: false, baseUrl: '', appId: '', publicKeyHex: '' }),
      'utf8',
    )
    const res = runScript({ LIANXIA_BAKE_REQUIRE_IDENTITY: '1' })
    expect(res.status).toBe(3)
    expect(res.stderr).toContain('LIANXIA_BAKE_REQUIRE_IDENTITY')
  })

  it('exits 3 when mode 3 writes a placeholder', () => {
    if (existsSync(OUT_PATH)) rmSync(OUT_PATH)
    const res = runScript({ LIANXIA_BAKE_REQUIRE_IDENTITY: '1' })
    expect(res.status).toBe(3)
  })

  it('passes when mode 1 baked a real identity', () => {
    if (existsSync(OUT_PATH)) rmSync(OUT_PATH)
    const res = runScript({
      LIANXIA_BAKE_REQUIRE_IDENTITY: '1',
      LIANXIA_BAKE_BASE_URL: PROD_URL,
      LIANXIA_BAKE_APP_ID: 'prod-app',
      LIANXIA_BAKE_PUBLIC_KEY_HEX: KEY,
    })
    expect(res.status).toBe(0)
    expect(readOut()).toMatchObject({ enabled: true, appId: 'prod-app' })
  })

  it('exits 3 on a key-less bake (empty publicKeyHex would ship a broken trust set)', () => {
    if (existsSync(OUT_PATH)) rmSync(OUT_PATH)
    const res = runScript({
      LIANXIA_BAKE_REQUIRE_IDENTITY: '1',
      LIANXIA_BAKE_BASE_URL: PROD_URL,
      LIANXIA_BAKE_APP_ID: 'prod-app',
    })
    expect(res.status).toBe(3)
    expect(res.stderr).toContain('publicKeyHex')
  })

  it('passes when the kept file is an enabled full identity (rotation trust-set array ok)', () => {
    writeFileSync(
      OUT_PATH,
      JSON.stringify({ enabled: true, baseUrl: PROD_URL, appId: 'prod-app', publicKeyHex: [KEY, 'cd'.repeat(32)] }),
      'utf8',
    )
    const res = runScript({ LIANXIA_BAKE_REQUIRE_IDENTITY: '1' })
    expect(res.status).toBe(0)
  })
})
