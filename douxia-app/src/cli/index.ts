/**
 * CLI entry logic — parse, dispatch, envelope, exit codes.
 *
 * No Electron and no database at module load: command modules are loaded via
 * dynamic import and the DB is opened only for commands that need it, so
 * `help` and usage errors work even when the DB file is unusable.
 */
import { parseArgs, type ParsedArgs } from './args'
import { openCliDb, closeCliDb, initCliLogger, resolveDbPath } from './db'
import { CliError, emitError, emitResult, stdIo, type CliIo } from './output'
import * as L from '../shared/logger'
import { topHelp } from './commands/help'

interface CommandModule {
  run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number>
}

interface CommandSpec {
  needsDb: boolean
  load: () => Promise<CommandModule>
}

const COMMANDS: Record<string, CommandSpec> = {
  list: { needsDb: true, load: () => import('./commands/list') },
  export: { needsDb: true, load: () => import('./commands/export') },
  aggregate: { needsDb: true, load: () => import('./commands/export') },
  import: { needsDb: true, load: () => import('./commands/import') },
  cleanup: { needsDb: true, load: () => import('./commands/cleanup') },
  tags: { needsDb: true, load: () => import('./commands/tags') },
  cards: { needsDb: true, load: () => import('./commands/cards') },
  notes: { needsDb: true, load: () => import('./commands/notes') },
  auth: { needsDb: false, load: () => import('./commands/auth') },
  license: { needsDb: true, load: () => import('./commands/license') },
  help: { needsDb: false, load: () => import('./commands/help') }
}

export async function runCli(argv: string[], io: CliIo = stdIo): Promise<number> {
  let args: ParsedArgs
  try {
    args = parseArgs(argv)
  } catch (err) {
    return emitError(io, argv.includes('--json'), 'cli', err)
  }

  // Same vocabulary as flagBool: only explicit falsey strings disable --json.
  const jsonRaw = args.flags.json
  const json = jsonRaw !== undefined && !['false', '0', 'no'].includes(String(jsonRaw).toLowerCase())

  if (args.flags.help === true) {
    // `douxia list --help` → help topic "list"; bare `--help` → general help
    const topic = args.command !== null && args.command !== 'help' ? args.command : null
    args = { ...args, command: 'help', action: null, positionals: topic ? [topic] : [] }
  }
  if (args.command === null) {
    emitResult(io, json, 'help', { topic: null, text: topHelp() }, () => topHelp())
    return 0
  }

  const spec = COMMANDS[args.command]
  if (!spec) {
    return emitError(
      io,
      json,
      args.command,
      new CliError('USAGE', `unknown command "${args.command}" (known: ${Object.keys(COMMANDS).join(', ')})`)
    )
  }

  await initCliLogger()
  L.checkpoint('cli', { step: `cli.${args.command}`, action: 'enter', context: { argv } })
  const t0 = Date.now()

  let openedDb = false
  try {
    if (spec.needsDb) {
      await openCliDb(resolveDbPath(args))
      openedDb = true
    }
    const mod = await spec.load()
    const code = await mod.run(args, io, json)
    L.checkpoint('cli', {
      step: `cli.${args.command}`,
      action: 'exit',
      result: code === 0 ? 'success' : 'failed',
      durationMs: Date.now() - t0,
      context: { exit_code: code }
    })
    return code
  } catch (err) {
    L.checkpoint('cli', {
      step: `cli.${args.command}`,
      action: 'error',
      result: 'failed',
      durationMs: Date.now() - t0,
      context: { error: err instanceof Error ? err.message : String(err) }
    })
    return emitError(io, json, args.command, err)
  } finally {
    if (openedDb) await closeCliDb()
  }
}
