/**
 * Build the DouXia CLI bundles:
 *   out/cli/douxia-cli.js     — node CJS bundle (commands, DB, engines)
 *   out/cli/capture-<v>.js    — browser IIFE page bundles (DOM scrapers),
 *                               injected into Playwright pages via addInitScript
 *
 * Externals stay in node_modules and are required at runtime: native modules
 * (better-sqlite3, electron), the browser driver (playwright), the log sink
 * (pino/pino-roll), native crypto (kylinmask), and node builtins.
 */
import { cpSync, mkdirSync } from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import { build } from 'esbuild'

const here = dirname(fileURLToPath(import.meta.url))
const root = join(here, '..')
const outDir = join(root, 'out', 'cli')
mkdirSync(outDir, { recursive: true })

const nodeExternals = [
  'electron',
  'better-sqlite3',
  'playwright',
  'playwright-core',
  'pino',
  'pino-roll',
  '@kylinlab/kylinmask',
  // The `license status` diagnostic shares the GUI's licensing/config modules,
  // which import the LianXia SDK (native koffi FFI) — keep it external like the
  // other native deps so esbuild never tries to bundle the .node binary.
  '@lianxia/sdk',
  'koffi'
]

// Page bundles run in a real browser page: node builtins must be external so
// the guarded `typeof require === "function"` checks in shared/logger.ts stay
// inert instead of failing to resolve at build time.
const browserBuiltins = [
  'assert', 'async_hooks', 'buffer', 'child_process', 'cluster', 'console', 'constants', 'crypto',
  'dgram', 'dns', 'domain', 'events', 'fs', 'fs/promises', 'http', 'https', 'inspector', 'module',
  'net', 'os', 'path', 'perf_hooks', 'process', 'punycode', 'querystring', 'readline', 'repl',
  'stream', 'string_decoder', 'timers', 'tls', 'tty', 'url', 'util', 'v8', 'vm', 'worker_threads',
  'zlib', 'node:*'
]

const VENDORS = ['doubao', 'yuanbao', 'deepseek', 'gpt']

async function main() {
  await build({
    entryPoints: [join(root, 'src', 'cli', 'main.ts')],
    outfile: join(outDir, 'douxia-cli.js'),
    bundle: true,
    platform: 'node',
    format: 'cjs',
    target: 'node22',
    external: nodeExternals,
    logLevel: 'info'
  })

  for (const vendor of VENDORS) {
    await build({
      entryPoints: [join(root, 'src', 'cli', 'page', `${vendor}.ts`)],
      outfile: join(outDir, `capture-${vendor}.js`),
      bundle: true,
      platform: 'browser',
      format: 'iife',
      target: 'chrome120',
      external: [...browserBuiltins, ...nodeExternals],
      logLevel: 'info'
    })
  }
  // skill.ts resolves assets as join(__dirname, 'skills', …). In this bundle
  // __dirname is out/cli, so the markdown snapshot must sit next to the bundle
  // (mirrors copySkillMarkdown for out/main) or every `notes generate` run in
  // the shipped CLI fails with "skill asset missing".
  cpSync(join(root, 'src', 'main', 'skills'), join(outDir, 'skills'), { recursive: true })
  console.error(`[build-cli] done -> ${outDir}`)
}

main().catch((err) => {
  console.error(err)
  process.exit(1)
})
