/**
 * Database opening for CLI runs.
 *
 * The CLI always passes an explicit path (Electron's `app` does not exist
 * outside the GUI, and src/main/paths.ts imports electron at module load),
 * resolved in priority order: --db flag → DOUXIA_DB_PATH env → default
 * config-dir path (src/cli/paths.ts).
 *
 * main/database is loaded via dynamic import inside the open function so
 * unit tests that import pure helpers from this module never pull in the
 * native better-sqlite3 binding.
 */
import { CliError } from './output'
import { defaultDbPath, logDir } from './paths'
import type { ParsedArgs } from './args'
import { flagString } from './args'
import * as L from '../shared/logger'

export function resolveDbPath(args: ParsedArgs, env: NodeJS.ProcessEnv = process.env): string {
  const flag = flagString(args, 'db')
  if (flag) return flag
  const fromEnv = env.DOUXIA_DB_PATH
  if (fromEnv) return fromEnv
  return defaultDbPath(env)
}

/** Open the shared database — same schema and migrations as the GUI. */
export async function openCliDb(dbPath: string): Promise<void> {
  try {
    const database = await import('../main/database')
    database.initDatabase(dbPath)
  } catch (err) {
    throw new CliError(
      'DB',
      `failed to open database at ${dbPath}: ${err instanceof Error ? err.message : String(err)}`
    )
  }
}

export async function closeCliDb(): Promise<void> {
  try {
    const database = await import('../main/database')
    database.closeDatabase()
  } catch {
    /* already closed or never opened */
  }
}

/** Route CLI trace logs to the shared log dir (same sink convention as GUI). */
export async function initCliLogger(): Promise<void> {
  try {
    await L.initLogger({ logDir: logDir() })
  } catch (err) {
    process.stderr.write(`warn: file log sink unavailable: ${err instanceof Error ? err.message : String(err)}\n`)
  }
}
