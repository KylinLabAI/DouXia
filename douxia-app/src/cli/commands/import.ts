/** `douxia import` — headless import from AI chat platforms via Playwright. */
import { existsSync } from 'fs'
import type { ParsedArgs } from '../args'
import { flagBool, flagInt, flagString } from '../args'
import type { CliIo, CliErrorCode } from '../output'
import { CliError, emitResult } from '../output'
import { resolveVendorNames } from '../vendors'
import { authStatePath } from '../paths'

interface VendorOutcome {
  vendor: string
  ok: boolean
  code?: CliErrorCode
  error?: string
  discovered?: number
  imported?: number
  skipped?: number
  failed?: { id: string; title: string; reason: string }[]
  groupNames?: string[]
  groupsApplied?: number
  durationMs?: number
}

/**
 * Pure failure aggregation (unit-tested): any failed vendor OR any failed
 * conversation inside a vendor flips the envelope to ok:false and exit 1 —
 * same contract as `export` reporting missing ids.
 */
export function computeImportFailure(
  results: VendorOutcome[]
): { failed: VendorOutcome[]; failure?: { code: CliErrorCode; message: string } } {
  const failed = results.filter((r) => !r.ok || (r.failed?.length ?? 0) > 0)
  if (failed.length === 0) return { failed }
  const describe = (r: VendorOutcome): string =>
    r.ok
      ? `${r.vendor} (${(r.failed ?? []).length} conversation(s) failed: ${(r.failed ?? [])
          .slice(0, 3)
          .map((f) => f.title)
          .join(', ')})`
      : `${r.vendor} (${r.error})`
  return {
    failed,
    failure: {
      code: failed[0].code || 'IO',
      message: `${failed.length}/${results.length} vendor(s) failed: ${failed.map(describe).join('; ')}`
    }
  }
}

export async function run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number> {
  const { loadVendorSpecs } = await import('../specs')
  const { createPlaywrightFactory, runVendorImport } = await import('../headless')

  const specs = await loadVendorSpecs()
  const names = resolveVendorNames(flagString(args, 'vendor'), specs.map((s) => s.name))

  const storageStateOverride = flagString(args, 'storage-state')
  if (storageStateOverride && names.length > 1) {
    throw new CliError(
      'USAGE',
      '--storage-state applies to a single vendor — add --vendor <name>, or rely on the per-vendor cli-auth state'
    )
  }
  const groups = args.flags['no-groups'] !== true
  const opts = {
    limit: flagInt(args, 'limit'),
    groups,
    settleMs: flagInt(args, 'settle-ms', 1500) ?? 1500,
    retries: flagInt(args, 'retries', 1) ?? 1,
    headed: flagBool(args, 'headed'),
    pageConsole: flagBool(args, 'page-console')
  }
  if (opts.settleMs < 0 || opts.retries < 0) throw new CliError('USAGE', '--settle-ms and --retries must be >= 0')

  const openPage = createPlaywrightFactory(io)
  const results: VendorOutcome[] = []

  for (const name of names) {
    const spec = specs.find((s) => s.name === name)
    if (!spec) continue
    const storageState = storageStateOverride || authStatePath(name)
    if (!existsSync(storageState)) {
      results.push({
        vendor: name,
        ok: false,
        code: 'AUTH',
        error: `auth state not found: ${storageState} — run "douxia auth login --vendor ${name}" first`
      })
      continue
    }
    try {
      const r = await runVendorImport(spec, { ...opts, storageState }, openPage)
      results.push({ ...r, ok: true })
    } catch (err) {
      results.push({
        vendor: name,
        ok: false,
        code: err instanceof CliError ? err.code : 'INTERNAL',
        error: err instanceof Error ? err.message : String(err)
      })
    }
  }

  const { failed, failure } = computeImportFailure(results)

  emitResult(
    io,
    json,
    'import',
    { results },
    () =>
      results
        .map((r) =>
          r.ok
            ? `${r.vendor}: ${r.discovered} discovered, ${r.imported} imported, ${r.skipped} skipped, ${r.failed?.length ?? 0} failed` +
              (r.groupsApplied ? `, groups [${(r.groupNames || []).join(', ')}] → ${r.groupsApplied} row(s)` : '')
            : `${r.vendor}: FAILED [${r.code}] ${r.error}`
        )
        .join('\n'),
    failure
  )
  return failed.length > 0 ? 1 : 0
}
