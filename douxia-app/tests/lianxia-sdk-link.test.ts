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
    expect(dep.platform).toBe('ts-any')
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
