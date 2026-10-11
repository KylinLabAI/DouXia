#!/usr/bin/env node
/**
 * DouXia CLI launcher (npm run cli -- ...).
 *
 * better-sqlite3 is compiled for the Electron ABI, so on a typical dev
 * machine plain Node cannot load it. This launcher:
 *   1. builds out/cli/douxia-cli.js on first run (and whenever missing)
 *   2. probes the current runtime's ability to load better-sqlite3
 *   3. respawns itself under Electron with ELECTRON_RUN_AS_NODE=1 when the
 *      ABI does not match (same binary the GUI uses)
 *   4. otherwise requires the bundle directly
 */
'use strict'

const { spawnSync } = require('child_process')
const { existsSync, readdirSync, statSync } = require('fs')
const { join } = require('path')

const root = join(__dirname, '..')
const bundle = join(root, 'out', 'cli', 'douxia-cli.js')
const buildScript = join(__dirname, 'build-cli.mjs')
const alreadyUnderElectron = !!process.env.ELECTRON_RUN_AS_NODE

function build() {
  const res = spawnSync(process.execPath, [buildScript], { stdio: 'inherit', cwd: root })
  if (res.status !== 0) {
    console.error('[cli] build failed')
    process.exit(res.status || 1)
  }
}

function newestMtime(dir) {
  let t = 0
  for (const e of readdirSync(dir, { withFileTypes: true })) {
    const p = join(dir, e.name)
    if (e.isDirectory()) t = Math.max(t, newestMtime(p))
    else {
      const m = statSync(p).mtimeMs
      if (m > t) t = m
    }
  }
  return t
}

// Rebuild not only when the bundle is missing but also when any bundled
// source (src/cli, src/shared, src/main) or the build script is newer —
// otherwise stale out/cli/*.js keeps running after a source edit.
function bundleStale() {
  if (!existsSync(bundle)) return true
  // skill.ts reads the markdown snapshot from <bundle dir>/skills (see
  // scripts/build-cli.mjs) — a bundle without it fails every notes generate.
  // Check a sentinel file, not the directory: an interrupted copy can leave a
  // partial skills/ dir that would otherwise pass an existence-only check.
  if (!existsSync(join(root, 'out', 'cli', 'skills', 'create-knowledge-doc', 'SKILL.md'))) {
    return true
  }
  const bt = statSync(bundle).mtimeMs
  if (statSync(buildScript).mtimeMs > bt) return true
  for (const d of [['src', 'cli'], ['src', 'shared'], ['src', 'main']]) {
    if (newestMtime(join(root, ...d)) > bt) return true
  }
  return false
}

if (bundleStale()) build()

let abiOk = true
try {
  // better-sqlite3 >= 12 loads the native binding lazily at Database(), so
  // opening an in-memory db is the only reliable ABI probe.
  const Database = require(join(root, 'node_modules', 'better-sqlite3'))
  const probe = new Database(':memory:')
  probe.close()
} catch (err) {
  const msg = String(err && err.message)
  if (/Cannot find module/i.test(msg)) {
    console.error('[cli] better-sqlite3 is not installed — run "npm install" first')
    process.exit(1)
  }
  // NODE_MODULE_VERSION mismatch (or any load failure): try the Electron runtime.
  abiOk = false
}

if (abiOk) {
  require(bundle)
} else if (alreadyUnderElectron) {
  console.error('[cli] better-sqlite3 failed to load even under Electron — run "npm run postinstall"')
  process.exit(1)
} else {
  let electronPath = null
  try {
    electronPath = require('electron')
  } catch {
    /* not installed */
  }
  if (typeof electronPath !== 'string' || !existsSync(electronPath)) {
    console.error('[cli] native module ABI mismatch and no Electron binary found — run "npm install"')
    process.exit(1)
  }
  const res = spawnSync(electronPath, [__filename, ...process.argv.slice(2)], {
    stdio: 'inherit',
    env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
  })
  process.exit(res.status === null ? 1 : res.status)
}
