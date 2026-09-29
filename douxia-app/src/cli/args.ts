/**
 * Hand-rolled argv parser for the DouXia CLI.
 *
 * Rules:
 *   --k=v / --k v / bare --k (true) / -h short alias
 *   First non-flag token = command, second = sub-action (e.g. `tags export`)
 *   Remaining non-flag tokens = positionals
 *   A token starting with a digit after '-' (e.g. -30) is a value, not a flag
 * No external dependency (repo has no arg parser, nothing speculative).
 */
import { CliError } from './output'

export interface ParsedArgs {
  command: string | null
  action: string | null
  flags: Record<string, string | boolean>
  positionals: string[]
}

const SHORT_ALIASES: Record<string, string> = {
  h: 'help'
}

/**
 * Flags that are always boolean: never consume the following token as their
 * value, so `douxia --help list` keeps `list` as the help topic and
 * `list --json <anything>` keeps positionals intact. Explicit values stay
 * available via `--flag=<value>` (e.g. `--json=false`).
 */
const BOOLEAN_FLAGS = new Set([
  'help',
  'json',
  'headed',
  'stdout',
  'dry-run',
  'purge-deleted',
  'no-groups',
  'page-console'
])

export function parseArgs(argv: string[]): ParsedArgs {
  const flags: Record<string, string | boolean> = {}
  const positionals: string[] = []

  let i = 0
  while (i < argv.length) {
    const tok = argv[i]
    if (tok === '--') {
      positionals.push(...argv.slice(i + 1))
      break
    }
    if (isFlagToken(tok)) {
      const body = tok.replace(/^--?/, '')
      const eq = body.indexOf('=')
      if (eq >= 0) {
        const key = body.slice(0, eq)
        if (!key) throw new CliError('USAGE', `invalid flag: ${tok}`)
        flags[key] = body.slice(eq + 1)
      } else {
        const key = SHORT_ALIASES[body] || body
        if (BOOLEAN_FLAGS.has(key)) {
          flags[key] = true
          i += 1
          continue
        }
        const next = argv[i + 1]
        if (next !== undefined && !isFlagToken(next)) {
          flags[key] = next
          i += 2
          continue
        }
        flags[key] = true
      }
      i += 1
      continue
    }
    positionals.push(tok)
    i += 1
  }

  const [command = null, action = null, ...rest] = positionals
  return { command, action, flags, positionals: action ? rest : positionals.slice(1) }
}

function isFlagToken(tok: string): boolean {
  if (!tok.startsWith('-') || tok === '-') return false
  // negative numbers like -30 are values, not flags
  if (/^-\d/.test(tok)) return false
  return true
}

export function flagString(args: ParsedArgs, name: string): string | undefined {
  const v = args.flags[name]
  if (v === undefined || v === true) return undefined
  return String(v)
}

export function flagBool(args: ParsedArgs, name: string): boolean {
  const v = args.flags[name]
  if (v === undefined) return false
  if (v === true || v === 'true' || v === '1' || v === 'yes') return true
  if (v === false || v === 'false' || v === '0' || v === 'no') return false
  throw new CliError('USAGE', `--${name} expects true/false, got "${String(v)}"`)
}

export function flagInt(args: ParsedArgs, name: string, fallback?: number): number | undefined {
  const v = flagString(args, name)
  if (v === undefined) return fallback
  const n = Number.parseInt(v, 10)
  if (!Number.isFinite(n)) throw new CliError('USAGE', `--${name} expects an integer, got "${v}"`)
  return n
}
