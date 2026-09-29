/**
 * Regression tests for TODO-004 — sandboxed preload bundles must be self-contained.
 *
 * Electron sandboxed preload scripts cannot `require()` relative files. With
 * several preload entries, Rollup hoists every module shared by 2+ entries into
 * `out/preload/chunks/*.js` and the entry then starts with
 * `require("./chunks/...")`, which throws before any IPC listener registers —
 * the whole yuanbao capture flow dies with NO_CONVERSATIONS.
 *
 * These tests guard the two halves of the fix:
 *   1. `inlineSharedPreloadModules()` gives each preload entry its own copy of a
 *      `src/shared/*` module (distinct id per entry ⇒ single importer ⇒ inlined).
 *   2. The emitted preload bundles really contain no relative `require()`.
 */
import { describe, it, expect } from 'vitest'
import { resolve, join } from 'path'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { build } from 'vite'
import { externalizeDepsPlugin } from 'electron-vite'
import { inlineSharedPreloadModules } from '../electron.vite.config'

const APP_ROOT = resolve(__dirname, '..')
const PRELOAD_ENTRIES = [
  'index',
  'doubao-capture',
  'yuanbao-capture',
  'deepseek-capture',
  'gpt-capture',
]

/** A minimal rollup plugin context — the plugin only calls `this.resolve()`. */
function fakePluginContext(resolveImpl: (source: string) => { id: string } | null) {
  return { resolve: (source: string) => Promise.resolve(resolveImpl(source)) } as never
}

describe('inlineSharedPreloadModules (build-time chunk elimination)', () => {
  const plugin = inlineSharedPreloadModules()
  type Hook = (
    this: never,
    source: string,
    importer: string | undefined,
  ) => Promise<string | null>
  const resolveId = plugin.resolveId as unknown as Hook

  it('gives each preload entry its own copy of a shared module', async () => {
    const importer = join(APP_ROOT, 'src/preload/yuanbao-capture.ts')
    const id = await resolveId.call(
      fakePluginContext(() => ({ id: join(APP_ROOT, 'src/shared/logger.ts') })),
      '../shared/logger',
      importer,
    )
    expect(id).toBeTruthy()
    expect((id as string).replace(/\\/g, '/')).toContain('src/shared/logger.ts')
    expect(id).toContain('?preload-entry=yuanbao-capture')
  })

  it('emits a distinct module id per entry so Rollup cannot share it into a chunk', async () => {
    const ctx = fakePluginContext(() => ({ id: join(APP_ROOT, 'src/shared/logger.ts') }))
    const ids = await Promise.all(
      PRELOAD_ENTRIES.map((entry) =>
        resolveId.call(ctx, '../shared/logger', join(APP_ROOT, `src/preload/${entry}.ts`)),
      ),
    )
    expect(ids.every((id): id is string => typeof id === 'string')).toBe(true)
    expect(new Set(ids).size).toBe(PRELOAD_ENTRIES.length)
  })

  it('leaves non-shared and non-preload imports untouched', async () => {
    const ctx = fakePluginContext((source) => ({ id: join(APP_ROOT, source) }))
    // Not a `src/shared/*` module.
    expect(await resolveId.call(ctx, './dom-utils', join(APP_ROOT, 'src/preload/index.ts'))).toBeNull()
    // Shared module, but imported from outside the preload graph (e.g. main).
    expect(await resolveId.call(ctx, '../shared/logger', join(APP_ROOT, 'src/main/ipc.ts'))).toBeNull()
    // External / bare specifier.
    expect(await resolveId.call(ctx, 'electron', join(APP_ROOT, 'src/preload/index.ts'))).toBeNull()
  })

  it('covers nested preload directories and shared→shared imports', async () => {
    const ctx = fakePluginContext(() => ({ id: join(APP_ROOT, 'src/shared/title.ts') }))
    // A preload file nested one level down is still covered.
    const nested = await resolveId.call(
      ctx,
      '../../shared/title',
      join(APP_ROOT, 'src/preload/nested/helper.ts'),
    )
    expect(nested).toContain('?preload-entry=helper')
    // A shared module imported by an already-tagged module inherits the same
    // entry tag, so shared→shared imports stay inside one entry's copy.
    const propagated = await resolveId.call(
      ctx,
      './title',
      join(APP_ROOT, 'src/shared/logger.ts') + '?preload-entry=yuanbao-capture',
    )
    expect(propagated).toContain('?preload-entry=yuanbao-capture')
  })
})

describe('emitted preload bundles are self-contained', () => {
  it(
    'builds every preload entry without emitting relative requires',
    async () => {
      const outDir = mkdtempSync(join(tmpdir(), 'douxia-preload-bundle-'))
      try {
        await build({
          configFile: false,
          root: APP_ROOT,
          logLevel: 'warn',
          plugins: [externalizeDepsPlugin(), inlineSharedPreloadModules()],
          build: {
            outDir,
            emptyOutDir: true,
            minify: false,
            // Mirrors electron-vite's preload build: an SSR-style (Node) build
            // keeps `require("electron")` as a plain CJS external instead of
            // routing it through Vite's ESM interop helper (which would become
            // yet another shared chunk).
            ssr: true,
            rollupOptions: {
              input: Object.fromEntries(
                PRELOAD_ENTRIES.map((name) => [name, join(APP_ROOT, 'src/preload', `${name}.ts`)]),
              ),
              output: {
                format: 'cjs',
                entryFileNames: '[name].js',
                // Mirrors electron-vite: shared chunks land in `chunks/`, so the
                // "no chunks/" assertion below can actually fail on a regression.
                chunkFileNames: 'chunks/[name]-[hash].js',
              },
            },
          },
        })

        // Normalize separators: readdirSync() yields `chunks\...` on Windows.
        const emitted = readdirSync(outDir, { recursive: true })
          .map(String)
          .map((f) => f.replace(/\\/g, '/'))
          .filter((f) => f.endsWith('.js'))
        // Exactly the entries — any extra .js file would be a shared chunk.
        expect(emitted.length).toBe(PRELOAD_ENTRIES.length)

        // No chunk directory at all — that is the whole point of the fix.
        expect(emitted.filter((f) => f.includes('chunks/')).length).toBe(0)

        const violations = emitted.flatMap((file) => {
          const code = readFileSync(join(outDir, file), 'utf8')
          return [...code.matchAll(/require\(\s*["']\.\.?\/[^"']*["']\s*\)/g)].map(
            (m) => `${file}: ${m[0]}`,
          )
        })
        expect(violations).toEqual([])

        // The sandboxed entry still carries its runtime: logger + load marker.
        const yuanbao = readFileSync(join(outDir, 'yuanbao-capture.js'), 'utf8')
        expect(yuanbao).toContain('Preload script loaded')
        expect(yuanbao).toMatch(/require\(\s*["']electron["']\s*\)/)
      } finally {
        rmSync(outDir, { recursive: true, force: true })
      }
    },
    120000,
  )
})
