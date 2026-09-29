/**
 * Vendor name resolution for CLI commands (pure — unit-testable without
 * touching the engine registry, which pulls in better-sqlite3).
 * Callers pass `getEngineNames()` from src/main/engines/registry.ts so the
 * canonical source stays the registry itself.
 */
import { CliError } from './output'

export const KNOWN_VENDORS = ['doubao', 'yuanbao', 'deepseek', 'gpt'] as const

export type VendorName = (typeof KNOWN_VENDORS)[number]

/** `--vendor all` (default) → every engine; otherwise comma-separated subset. */
export function resolveVendorNames(flag: string | undefined, allNames: readonly string[]): string[] {
  if (!flag || flag === 'all') return [...allNames]
  const names = flag
    .split(',')
    .map((s) => s.trim())
    .filter(Boolean)
  if (names.length === 0) throw new CliError('USAGE', '--vendor expects a vendor name or "all"')
  const unknown = names.filter((n) => !allNames.includes(n))
  if (unknown.length > 0) {
    throw new CliError('USAGE', `unknown vendor(s): ${unknown.join(', ')} (known: ${allNames.join(', ')})`)
  }
  return [...new Set(names)]
}
