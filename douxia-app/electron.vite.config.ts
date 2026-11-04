import { resolve, basename } from 'path'
import { execSync } from 'child_process'
import { mkdirSync, cpSync } from 'fs'
import { defineConfig, externalizeDepsPlugin } from 'electron-vite'
import vue from '@vitejs/plugin-vue'
import type { Plugin } from 'vite'

/**
 * Sandboxed preload scripts cannot `require()` relative files (Electron
 * limitation). With several preload entries, Rollup hoists every module shared
 * by 2+ entries into `out/preload/chunks/*.js`, and the entry then starts with
 * `require("./chunks/...")` — which throws inside a sandboxed preload before any
 * IPC listener is registered, so the whole capture flow dies (TODO-004).
 *
 * This plugin gives every preload entry its own copy of a `src/shared/*` module:
 * the same file is resolved under a per-entry id, so Rollup sees a module with a
 * single importer and inlines it instead of emitting a chunk. The emitted
 * preload files stay CJS and keep the exact same runtime API — they just carry
 * their own copy of the shared code.
 */
export function inlineSharedPreloadModules(): Plugin {
  const norm = (p: string): string => p.replace(/\\/g, '/')
  return {
    name: 'douxia-inline-shared-preload-modules',
    enforce: 'pre',
    async resolveId(source, importer) {
      if (!importer || !source.startsWith('.')) return null
      const file = importer.split('?')[0]
      // An already-tagged shared module stays inside the same entry's copy, so
      // shared→shared imports cannot fall back to a chunk either.
      const tagged = /\?preload-entry=([^?]+)$/.exec(importer)
      if (!tagged && !norm(file).includes('/src/preload/')) return null
      const resolved = await this.resolve(source, file, { skipSelf: true })
      if (!resolved) return null
      // Matched on the resolved id so directory imports (`../shared`) count too.
      if (!/\/src\/shared\//.test(norm(resolved.id))) return null
      const entry = tagged ? tagged[1] : basename(file).replace(/\.[cm]?[jt]sx?$/, '')
      return `${resolved.id}?preload-entry=${entry}`
    }
  }
}

/**
 * The knowledge-note skill markdown is loaded at runtime via fs.readFileSync
 * (src/main/notes/skill.ts) so the same code path works in the bundled app,
 * vitest and the esbuild-register based IPC runner. Copy the assets next to
 * the bundled main entry so out/main can resolve them.
 */
export function copySkillMarkdown(): Plugin {
  return {
    name: 'douxia-copy-skill-markdown',
    writeBundle(options) {
      const outDir = options.dir || resolve(__dirname, 'out/main')
      const src = resolve(__dirname, 'src/main/skills')
      const dest = resolve(outDir, 'skills')
      mkdirSync(dest, { recursive: true })
      cpSync(src, dest, { recursive: true })
    }
  }
}

/**
 * Build-time git commit injection (TODO-018): a packaged artifact carries no
 * `.git`, and the installed app has no git metadata next to the executable, so
 * the HEAD SHA must be resolved while building and baked into the main bundle
 * as `process.env.DOUXIA_GIT_COMMIT`. The About page shows its first 7 chars;
 * a build outside a git checkout (source tarball, CI without .git) degrades to
 * 'unknown' instead of failing the build.
 */
export function resolveGitCommit(cwd: string = __dirname): string {
  try {
    return execSync('git rev-parse HEAD', {
      cwd,
      encoding: 'utf-8',
      stdio: ['ignore', 'pipe', 'ignore']
    }).trim()
  } catch {
    return 'unknown'
  }
}

export default defineConfig({
  main: {
    plugins: [externalizeDepsPlugin(), copySkillMarkdown()],
    define: {
      'process.env.DOUXIA_GIT_COMMIT': JSON.stringify(resolveGitCommit())
    },
    build: {
      rollupOptions: {
        // @lianxia/sdk is materialized into node_modules by
        // scripts/materialize-lianxia.mjs but deliberately NOT declared in
        // package.json (declaring it makes npm install koffi inside the
        // read-only store link → EACCES). externalizeDepsPlugin() only
        // externalizes declared deps, so the SDK would be bundled inline — and
        // Rollup's commonjs plugin chokes on the SDK's dynamic
        // require("node:child_process"), killing DeviceIdentity.getOrCreate()
        // and every LianXia flow. Externalize it explicitly so it resolves
        // from node_modules at runtime (same consumption mode as FaXia, where
        // it works in production).
        external: ['better-sqlite3', '@lianxia/sdk']
      }
    }
  },
  preload: {
    plugins: [externalizeDepsPlugin(), inlineSharedPreloadModules()],
    build: {
      rollupOptions: {
        input: {
          index: resolve(__dirname, 'src/preload/index.ts'),
          'doubao-capture': resolve(__dirname, 'src/preload/doubao-capture.ts'),
          'yuanbao-capture': resolve(__dirname, 'src/preload/yuanbao-capture.ts'),
          'deepseek-capture': resolve(__dirname, 'src/preload/deepseek-capture.ts'),
          'gpt-capture': resolve(__dirname, 'src/preload/gpt-capture.ts')
        }
      }
    }
  },
  renderer: {
    resolve: {
      alias: {
        '@': resolve('src/renderer/src')
      }
    },
    server: {
      port: 5273,
      strictPort: true
    },
    plugins: [vue()]
  }
})
