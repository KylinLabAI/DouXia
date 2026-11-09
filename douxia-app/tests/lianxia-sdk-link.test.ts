import { describe, expect, it } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join, resolve } from 'node:path'
import { materialize, materializeSdk } from '../../scripts/materialize-lianxia.mjs'

// Repo root — tests run with cwd = douxia-app, like every other vitest suite.
const REPO = resolve(__dirname, '..', '..')

function readJson(rel: string): any {
  return JSON.parse(readFileSync(join(REPO, rel), 'utf8'))
}

describe('LianXia SDK store link', () => {
  it('declares lianxia in kylinartifacts.json', () => {
    const manifest = readJson('kylinartifacts.json')
    const dep = manifest.dependencies.find((d: any) => d.product === 'lianxia')
    expect(dep).toBeTruthy()
    expect(dep.version).toBe('v0.1.0')
    // New manifest schema: languages only — the platform policy lives in the
    // lock ("auto"), never re-declared per dependency.
    expect(dep.platform).toBeUndefined()
    expect(dep.languages).toEqual(['ts'])
    expect(dep.link).toBe('douxia-app/vendor/lianxia')
  })

  it('pins the resolved lianxia store entry in kylinartifacts.lock', () => {
    const lock = readJson('kylinartifacts.lock')
    const dep = lock.dependencies.find((d: any) => d.product === 'lianxia')
    expect(dep).toBeTruthy()
    expect(dep.store_entry).toBe('store/lianxia/v0.1.0')
    expect(dep.link).toBe('douxia-app/vendor/lianxia')
    expect(dep.platforms['ts-any'].sha256).toMatch(/^[0-9a-f]{64}$/)
  })

  it('keeps the SDK out of npm package.json (it is materialized, not npm-installed)', () => {
    // npm created the linked package's own deps inside the read-only link target
    // (EACCES) when the SDK was declared; the store link stays the version of
    // record and node_modules is filled by scripts/materialize-lianxia.mjs.
    const pkg = readJson('douxia-app/package.json')
    expect(pkg.dependencies['@lianxia/sdk']).toBeUndefined()
    expect(pkg.workspaces).toBeUndefined()
    // koffi is the SDK's only runtime dependency; the materialized SDK resolves
    // it from the app's node_modules.
    expect(pkg.dependencies.koffi).toMatch(/^[~^]?2\./)
  })

  it('materializes the SDK on install instead of linking it', () => {
    const pkg = readJson('douxia-app/package.json')
    expect(pkg.scripts.preinstall).toBe('node ../scripts/pull-lianxia.mjs')
    expect(pkg.scripts['pull:sdk']).toBe('node ../scripts/pull-lianxia.mjs')
    expect(pkg.scripts.postinstall).toContain('node ../scripts/materialize-lianxia.mjs')
    expect(existsSync(join(REPO, 'scripts', 'pull-lianxia.py'))).toBe(true)
    expect(existsSync(join(REPO, 'scripts', 'pull-lianxia.mjs'))).toBe(true)
  })

  it('keeps the vendor link out of version control', () => {
    const gitignore = readFileSync(join(REPO, '.gitignore'), 'utf8')
    expect(gitignore).toMatch(/^douxia-app\/vendor\/lianxia$/m)
  })
})

describe('materializeSdk (behavioural)', () => {
  it('copies the linked package (including its native lib) as a real directory', () => {
    const root = mkdtempSync(join(tmpdir(), 'lianxia-materialize-'))
    // the store version dir: <version>/ts, whose own lib/<slug> ships the core
    const store = join(root, 'store')
    mkdirSync(join(store, 'ts', 'dist'), { recursive: true })
    mkdirSync(join(store, 'ts', 'lib', 'darwin-arm64'), { recursive: true })
    writeFileSync(join(store, 'ts', 'package.json'), '{"name":"@lianxia/sdk"}')
    writeFileSync(join(store, 'ts', 'dist', 'index.js'), 'module.exports={}')
    writeFileSync(join(store, 'ts', 'lib', 'darwin-arm64', 'liblianxia_sdk.dylib'), 'fake')

    // the repo-side vendor link is a symlink into the store
    const link = join(root, 'vendor', 'lianxia')
    mkdirSync(join(root, 'vendor'), { recursive: true })
    symlinkSync(store, link)
    const nodeModules = join(root, 'node_modules')

    expect(materializeSdk({ linkDir: link, nodeModules })).toBe(true)
    // SDK package resolved as a real directory (not a symlink -> realpath deps)
    expect(existsSync(join(nodeModules, '@lianxia', 'sdk', 'dist', 'index.js'))).toBe(true)
    // the SDK resolves its Rust core as <pkg>/lib/<slug> — it must survive the copy
    expect(existsSync(join(nodeModules, '@lianxia', 'sdk', 'lib', 'darwin-arm64', 'liblianxia_sdk.dylib'))).toBe(true)
    // re-running is idempotent
    expect(materializeSdk({ linkDir: link, nodeModules })).toBe(true)
  })

  it('reports a missing store link instead of throwing', () => {
    const nodeModules = mkdtempSync(join(tmpdir(), 'lianxia-materialize-empty-'))
    expect(materialize({ source: join(nodeModules, 'nope'), dest: join(nodeModules, 'x') })).toBe(false)
    expect(materializeSdk({ linkDir: join(nodeModules, 'nope'), nodeModules })).toBe(false)
  })
})

describe('main build keeps @lianxia/sdk external (TODO-019)', () => {
  /**
   * The SDK is not an npm dependency (materialize design), so
   * externalizeDepsPlugin() will not externalize it — if the main build config
   * did not name it, the SDK would be bundled inline and Rollup's commonjs
   * plugin would abort on the SDK's dynamic require("node:child_process"),
   * killing device identity and every LianXia flow with it. The config must
   * list it explicitly, mirroring FaXia where the SDK is a declared dep and
   * therefore already external.
   */
  const CONFIG = readFileSync(join(REPO, 'douxia-app', 'electron.vite.config.ts'), 'utf8')

  it('externalizes the SDK (and the native better-sqlite3) in the main build', () => {
    // main build's rollupOptions.external must name the SDK explicitly
    expect(CONFIG).toMatch(/external:\s*\[[^\]]*'better-sqlite3',[^\]]*'@lianxia\/sdk'/)
    // a remaining sanity: the preload build must not accidentally enumerate it
    // (main-only externalization; the preload entry only calls IPC)
    const preloadBlock = CONFIG.split('preload:')[1]?.split('renderer:')[0] ?? ''
    expect(preloadBlock).not.toContain('@lianxia/sdk')
  })

  it('the built main bundle resolves the SDK from node_modules instead of inlining it', () => {
    // Compile-only smoke check (out/ is generated; CI may test before building).
    const bundle = join(REPO, 'douxia-app', 'out', 'main', 'index.js')
    if (!existsSync(bundle)) {
      console.warn('[lianxia-sdk-link] out/main/index.js not built — bundle smoke check skipped')
      return
    }
    const js = readFileSync(bundle, 'utf8')
    // the SDK's dynamic require must not be baked in — bundling previously
    // crashed DeviceIdentity.getOrCreate() with "Could not dynamically require"
    expect(js).not.toContain('Could not dynamically require')
    expect(js).not.toContain('require("node:child_process")')
    // an external require proves the SDK is resolved at runtime from
    // node_modules (the materialized real directory with its lib/<slug> core)
    expect(js).toContain('require("@lianxia/sdk")')
  })
})
