/**
 * `douxia license status` — read-only LianXia license diagnostic.
 *
 * Prints the SAME snapshot the GUI sees: the offline license view and the
 * unified {allowed, enforced} gate, both computed by src/main/lianxia/licensing
 * from the shared settings table in the app database. Read-only: nothing here
 * writes settings or contacts the network (no license refresh).
 */
import type { ParsedArgs } from '../args'
import type { CliIo } from '../output'
import { emitResult } from '../output'
import { resolveDbPath } from '../db'
import { currentLicenseView, licenseGate, type SettingsLike } from '../../main/lianxia/licensing'
import { loadLianXiaConfig } from '../../main/lianxia/config'

export async function run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number> {
  const { getSetting } = await import('../../main/database')
  const settings = { get: getSetting } as SettingsLike
  const view = currentLicenseView(settings)
  const gate = licenseGate(settings)
  const cfg = loadLianXiaConfig()
  const payload = {
    dbPath: resolveDbPath(args),
    config: { enabled: cfg.enabled, provisioned: cfg.enabled && cfg.appId.length > 0 && cfg.baseUrl.length > 0 },
    view,
    gate,
  }
  const human = () =>
    [
      `status: ${view.status} (verified=${view.verified}, offlineGrace=${view.offlineGrace})`,
      `gate: allowed=${gate.allowed} enforced=${gate.enforced}${gate.reason ? ` — ${gate.reason}` : ''}`,
      `config: provisioned=${payload.config.provisioned} · db: ${payload.dbPath}`,
    ].join('\n')
  // A blocked gate is the diagnosed STATE, not a command crash: still emit the
  // full snapshot, but with the failure envelope (ok:false + LICENSE_GATE) and
  // exit code 3 so automation never mistakes a blocked gate for success.
  emitResult(io, json, 'license.status', payload, human,
    gate.allowed ? undefined : { code: 'LICENSE_GATE', message: gate.reason ?? 'license gate blocked' })
  return gate.allowed ? 0 : 3
}
