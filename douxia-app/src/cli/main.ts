/**
 * CLI process entry (bundled to out/cli/douxia-cli.js).
 * guard must be the FIRST import: it redirects console.log to stderr so the
 * stdout contract (payload / single JSON envelope) holds even when the logger
 * or a dependency prints before CLI code runs.
 */
import './guard'
import { runCli } from './index'
import { stdIo } from './output'

runCli(process.argv.slice(2), stdIo).then(
  (code) => {
    process.exitCode = code
    // Safety net: if a stray handle keeps the loop alive (e.g. a browser
    // process), force-exit after the event loop has had time to drain.
    setTimeout(() => process.exit(code), 5_000).unref()
  },
  (err: unknown) => {
    process.stderr.write(`error [INTERNAL]: ${err instanceof Error ? err.stack || err.message : String(err)}\n`)
    process.exitCode = 1
    setTimeout(() => process.exit(1), 5_000).unref()
  }
)
