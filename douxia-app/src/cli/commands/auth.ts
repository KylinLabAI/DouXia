/**
 * `douxia auth [status|login|import|logout]` — platform auth state for the
 * headless import. State lives in Playwright storageState JSON files under
 * <config-dir>/cli-auth/<vendor>.json (the GUI keeps its own cookies in the
 * Electron session; these files are CLI-only).
 */
import { chmodSync, existsSync, mkdirSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname } from 'path'
import type { ParsedArgs } from '../args'
import { flagInt, flagString } from '../args'
import type { CliIo } from '../output'
import { CliError, emitResult } from '../output'
import { authStatePath } from '../paths'
import { KNOWN_VENDORS, resolveVendorNames } from '../vendors'

interface StorageState {
  cookies?: { name?: string; expires?: number }[]
  origins?: unknown[]
}

function readState(path: string): StorageState | null {
  if (!existsSync(path)) return null
  try {
    return JSON.parse(readFileSync(path, 'utf8')) as StorageState
  } catch {
    return null
  }
}

export async function run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number> {
  const action = args.action || 'status'
  const { loadVendorSpecs } = await import('../specs')
  const specs = await loadVendorSpecs()
  const vendorFlag = flagString(args, 'vendor')
  const names = action === 'login' || action === 'import' ? requireVendor(vendorFlag) : resolveVendorNames(vendorFlag, specs.map((s) => s.name))

  if (action === 'status') {
    const items = names.map((name) => {
      const file = authStatePath(name)
      const state = readState(file)
      const cookies = state?.cookies || []
      const now = Date.now() / 1000
      return {
        vendor: name,
        file,
        exists: state !== null,
        cookies: cookies.length,
        expiredCookies: cookies.filter((c) => typeof c.expires === 'number' && c.expires > 0 && c.expires < now).length
      }
    })
    emitResult(io, json, 'auth.status', { items }, () =>
      items
        .map((i) => `${i.vendor}: ${i.exists ? `${i.cookies} cookie(s), ${i.expiredCookies} expired` : 'not logged in'} — ${i.file}`)
        .join('\n')
    )
    return 0
  }

  if (action === 'logout') {
    const removed: string[] = []
    const missing: string[] = []
    for (const name of names) {
      const file = authStatePath(name)
      if (existsSync(file)) {
        rmSync(file)
        removed.push(name)
      } else {
        missing.push(name)
      }
    }
    emitResult(io, json, 'auth.logout', { removed, missing }, () =>
      `removed: ${removed.length ? removed.join(', ') : '(none)'}${missing.length ? ` · already absent: ${missing.join(', ')}` : ''}`
    )
    return 0
  }

  if (action === 'import') {
    const from = flagString(args, 'from')
    if (!from) throw new CliError('USAGE', '--from <storageState.json> is required')
    if (!existsSync(from)) throw new CliError('IO', `file not found: ${from}`)
    let state: StorageState
    try {
      state = JSON.parse(readFileSync(from, 'utf8')) as StorageState
    } catch (err) {
      throw new CliError('IO', `invalid JSON in ${from}: ${err instanceof Error ? err.message : String(err)}`)
    }
    if (!Array.isArray(state.cookies)) throw new CliError('USAGE', `${from} is not a Playwright storageState file (missing cookies array)`)
    const to = authStatePath(names[0])
    mkdirSync(dirname(to), { recursive: true })
    writeFileSync(to, JSON.stringify(state, null, 2), { encoding: 'utf8', mode: 0o600 })
    tightenStatePerms(to)
    emitResult(io, json, 'auth.import', { vendor: names[0], file: to, cookies: state.cookies.length }, () =>
      `imported ${state.cookies!.length} cookie(s) for ${names[0]} → ${to}`
    )
    return 0
  }

  if (action === 'login') {
    const spec = specs.find((s) => s.name === names[0])
    if (!spec) throw new CliError('USAGE', `unknown vendor "${names[0]}"`)
    const timeoutSec = flagInt(args, 'timeout', 300) ?? 300
    if (timeoutSec < 1) throw new CliError('USAGE', '--timeout expects seconds >= 1')
    return await login(spec.name, spec.homeUrl, spec.parseConversationUrl.bind(spec), timeoutSec, io, json)
  }

  throw new CliError('USAGE', `unknown auth action "${action}" (expected status | login | import | logout)`)
}

function requireVendor(vendorFlag: string | undefined): string[] {
  if (!vendorFlag || vendorFlag === 'all') throw new CliError('USAGE', '--vendor <name> is required for this action')
  const names = resolveVendorNames(vendorFlag, KNOWN_VENDORS)
  if (names.length !== 1) throw new CliError('USAGE', 'this action accepts exactly one --vendor')
  return names
}

/**
 * Auth state files hold session cookies — owner-only permissions (0600).
 * Best-effort: Playwright creates the login file itself (mode not settable
 * there) and chmod is a no-op for meaningless bits on Windows.
 */
function tightenStatePerms(file: string): void {
  try {
    chmodSync(file, 0o600)
  } catch {
    /* best-effort */
  }
}

async function login(
  vendor: string,
  homeUrl: string,
  parseConversationUrl: (url: string) => string | null,
  timeoutSec: number,
  io: CliIo,
  json: boolean
): Promise<number> {
  const { chromium } = await import('playwright')
  const stateFile = authStatePath(vendor)
  io.err(`opening ${homeUrl} — log in to ${vendor} in the browser window (waiting up to ${timeoutSec}s)...`)

  const browser = await chromium.launch({ headless: false })
  try {
    const context = await browser.newContext()
    const page = await context.newPage()
    await page.goto(homeUrl, { waitUntil: 'domcontentloaded', timeout: 60_000 })

    const deadline = Date.now() + timeoutSec * 1000
    let loggedIn = false
    let closed = false
    while (Date.now() < deadline) {
      if (page.isClosed()) {
        closed = true
        break
      }
      const id = parseConversationUrl(page.url())
      if (id) {
        loggedIn = true
        break
      }
      await new Promise((r) => setTimeout(r, 1000))
    }
    // URL detection is best-effort: some platforms land on a chat-less URL
    // after login, or the user closes the window right after logging in.
    // Fall back to "the vendor host carries session cookies" so a successful
    // login still persists instead of timing out.
    if (!loggedIn) {
      try {
        const host = new URL(homeUrl).host
        const cookies = await context.cookies()
        loggedIn = cookies.some((c) => {
          const d = (c.domain || '').replace(/^\./, '')
          return d !== '' && (host === d || host.endsWith(`.${d}`))
        })
      } catch {
        loggedIn = false
      }
    }
    if (!loggedIn) {
      throw new CliError(
        'AUTH',
        closed
          ? 'browser window was closed and no session cookies were detected — log in, then wait for "login detected" before closing'
          : `login not detected within ${timeoutSec}s — timed out`
      )
    }

    mkdirSync(dirname(stateFile), { recursive: true })
    await context.storageState({ path: stateFile })
    tightenStatePerms(stateFile)
    emitResult(io, json, 'auth.login', { vendor, file: stateFile, url: page.url() }, () =>
      `login detected for ${vendor} — saved ${stateFile}`
    )
    return 0
  } finally {
    await browser.close().catch(() => undefined)
  }
}
