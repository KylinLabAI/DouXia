// Remove ELECTRON_RUN_AS_NODE before running a command.
//
// Why: editors like VS Code (an Electron app) inject ELECTRON_RUN_AS_NODE=1
// into their integrated terminals. Electron detects the variable with
// HasVar() (presence check — even an empty value counts), so a bare
// "ELECTRON_RUN_AS_NODE= cmd" POSIX prefix does NOT work on Windows, and
// setting it to an empty string via cross-env does NOT work either. The
// variable must actually be DELETED, which is what this wrapper does before
// spawning the real command.
//
// Usage: node scripts/no-run-as-node.js <command> [args...]
'use strict'

delete process.env.ELECTRON_RUN_AS_NODE

const { spawnSync } = require('node:child_process')

const [cmd, ...args] = process.argv.slice(2)
if (!cmd) {
  console.error('usage: node scripts/no-run-as-node.js <command> [args...]')
  process.exit(2)
}

const result = spawnSync(cmd, args, { stdio: 'inherit', shell: true })
process.exit(result.status ?? 1)
