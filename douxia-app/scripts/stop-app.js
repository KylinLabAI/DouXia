// Cross-platform: stop the running DouXia app (and its electron-vite watch
// server) before launching a new one.
//
// Why not a plain taskkill/pkill? On Windows the VS Code integrated terminal
// is itself Electron, so "kill all electron" would kill the editor. Instead we
// match processes by their command line (douxia-app electron path / the
// electron-vite dev server), which is portable across Windows, macOS, Linux.
//
// Behaviour: find matching PIDs -> send a graceful signal -> wait up to 5s ->
// force kill anything still alive.
//
// Usage: node scripts/stop-app.js
'use strict'

const { spawnSync } = require('node:child_process')

const MATCH = /douxia-app.*(electron|electron-vite)/i

function run(cmd, args) {
  return spawnSync(cmd, args, { encoding: 'utf8', windowsHide: true })
}

// --- platform-specific helpers -------------------------------------------------

function findPids() {
  const out =
    process.platform === 'win32'
      ? run(
          'powershell',
          [
            '-NoProfile',
            '-Command',
            "Get-CimInstance Win32_Process | Where-Object { $_.CommandLine -match 'douxia-app.*(electron|electron-vite)' } | Select-Object -ExpandProperty ProcessId"
          ]
        ).stdout
      : run('pgrep', ['-f', 'douxia-app.*(electron|electron-vite)']).stdout
  return out
    .split(/\s+/)
    .map((s) => s.trim())
    .filter((s) => /^\d+$/.test(s))
    .map(Number)
}

function isAlive(pid) {
  if (process.platform === 'win32') {
    const { stdout } = run('tasklist', ['/FI', `PID eq ${pid}`, '/NH'])
    return stdout.includes(String(pid))
  }
  return run('kill', ['-0', String(pid)]).status === 0
}

function gracefulKill(pid) {
  if (process.platform === 'win32') {
    // no /F -> sends WM_CLOSE to the window (graceful)
    return run('taskkill', ['/PID', String(pid)]).status === 0
  }
  return run('kill', ['-TERM', String(pid)]).status === 0
}

function forceKill(pid) {
  if (process.platform === 'win32') {
    return run('taskkill', ['/PID', String(pid), '/F']).status === 0
  }
  return run('kill', ['-KILL', String(pid)]).status === 0
}

function sleep(ms) {
  return new Promise((r) => setTimeout(r, ms))
}

// --- main ----------------------------------------------------------------------

async function main() {
  const pids = findPids()
  if (pids.length === 0) {
    console.log('No running DouXia processes found.')
    return 0
  }

  console.log(`Found ${pids.length} process(es): ${pids.join(', ')}`)
  for (const pid of pids) {
    if (isAlive(pid)) {
      console.log(`Sending graceful stop to PID ${pid}...`)
      gracefulKill(pid)
    }
  }

  // wait up to 5s for graceful shutdown
  const deadline = Date.now() + 5000
  while (Date.now() < deadline && pids.some(isAlive)) {
    await sleep(200)
  }

  let remaining = pids.filter(isAlive)
  if (remaining.length > 0) {
    console.log(`Force killing: ${remaining.join(', ')}`)
    for (const pid of remaining) forceKill(pid)
    await sleep(500)
    remaining = pids.filter(isAlive)
  }

  if (remaining.length === 0) {
    console.log('All DouXia processes stopped.')
    return 0
  }
  console.error(`Still running (needs manual attention): ${remaining.join(', ')}`)
  return 1
}

main().then((code) => process.exit(code))
