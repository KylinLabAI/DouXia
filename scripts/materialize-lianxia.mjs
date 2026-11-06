/**
 * Materialize the linked @lianxia/sdk into node_modules (runs on `postinstall`).
 *
 * Why this exists: the SDK is consumed through a KylinArtifacts **store link**
 * (`douxia-app/vendor/lianxia/ts` -> read-only, sha256-verified machine store).
 * A symlinked package resolves its dependencies along its **realpath**, so `require('koffi')` inside
 * the store would look in `<store>/.../node_modules` — never the app's —
 * and fail. Copying the package into `node_modules/@lianxia/sdk` as a real
 * directory makes dependency resolution (and the SDK's own
 * `__dirname/../lib/<slug>` native-core lookup) behave like any installed
 * package. `koffi` is declared as a direct app dependency and is hoisted to the
 * app's node_modules, so it resolves from there.
 *
 * The SDK is deliberately **not** an npm dependency: declaring it made npm
 * try to install `koffi` inside the read-only link target
 * (`vendor/lianxia/ts/node_modules` => EACCES) on this host, and declaring it
 * as a workspace failed the same way (workspace deps land in the workspace dir).
 * `install-links=true` is not an option either: it packs `@kylinlab/kylinmask`
 * too and breaks its gyp include paths, which only resolve through the store
 * link. The store link therefore stays the version of record
 * (kylinartifacts.json + kylinartifacts.lock), and this step materializes it
 * into node_modules after install.
 *
 * No SDK bytes are committed — this is uncommitted node_modules state, and
 * re-running is idempotent.
 */

import {
  chmodSync,
  cpSync,
  existsSync,
  lstatSync,
  mkdirSync,
  readdirSync,
  rmSync,
  statSync,
} from 'node:fs'
import path from 'node:path'
import { fileURLToPath } from 'node:url'

const HERE = path.dirname(fileURLToPath(import.meta.url))
const APP_DIR = path.resolve(HERE, '..', 'douxia-app')

/** Recursive `chmod u+w` so a read-only store copy stays usable by tooling. */
function makeWritable(root) {
  const st = statSync(root)
  chmodSync(root, st.mode | 0o200)
  if (!st.isDirectory()) return
  for (const entry of readdirSync(root)) makeWritable(path.join(root, entry))
}

/**
 * Copy `source` (a possibly store-symlinked path) to `dest` as a real tree.
 * Returns false when the source is absent — a missing SDK must not fail
 * `npm install`; it fails at the first real import instead.
 */
export function materialize({ source, dest }) {
  if (!existsSync(source)) return false
  mkdirSync(path.dirname(dest), { recursive: true })
  // remove prior state: an npm-created symlink, or a previous copy
  rmSync(dest, { recursive: true, force: true })
  cpSync(source, dest, { recursive: true, dereference: true })
  makeWritable(dest)
  // A dangling/relative link would defeat the whole point; assert a real dir.
  if (lstatSync(dest).isSymbolicLink()) {
    throw new Error(`materialize: ${dest} is still a symlink`)
  }
  return true
}

/**
 * Materialize the linked npm package (`<linkDir>/ts`) into node_modules.
 *
 * The published `ts-any` binding bundles only the *publisher's* host core
 * (`lib/darwin-x64` today), so a consumer on another OS must merge the platform
 * core slot the store assembles at the version root (`<linkDir>/lib/<slug>`).
 * Without it `require('@lianxia/sdk')` fails on Windows with ENOENT for
 * `lib/windows-x64/lianxia_sdk.dll`.
 */
export function materializeSdk({ linkDir, nodeModules }) {
  const dest = path.join(nodeModules, '@lianxia', 'sdk')
  const ok = materialize({ source: path.join(linkDir, 'ts'), dest })
  if (!ok) return false

  const os = process.platform === 'win32' ? 'windows' : process.platform === 'darwin' ? 'darwin' : 'linux'
  const slug = `${os}-${process.arch}`
  const bundled = path.join(dest, 'lib', slug)
  const core = path.join(linkDir, 'lib', slug)
  if (!existsSync(bundled) && existsSync(core)) {
    mkdirSync(path.dirname(bundled), { recursive: true })
    cpSync(core, bundled, { recursive: true, dereference: true })
    makeWritable(bundled)
    console.log(`[materialize-lianxia] merged platform core lib/${slug} from the store`)
  }
  return true
}

function main() {
  const ok = materializeSdk({
    linkDir: path.join(APP_DIR, 'vendor', 'lianxia'),
    nodeModules: path.join(APP_DIR, 'node_modules'),
  })
  if (!ok) {
    console.warn(
      '[materialize-lianxia] store link missing (douxia-app/vendor/lianxia/ts); run `npm run pull:sdk` first.',
    )
    return
  }
  console.log('[materialize-lianxia] node_modules/@lianxia/sdk <- douxia-app/vendor/lianxia/ts')
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  main()
}
