/**
 * Electron-free mirror of src/main/paths.ts (contract §12) for the CLI.
 *
 * main/paths.ts resolves every directory through Electron's app.getPath();
 * the CLI runs as plain Node (or Electron-as-Node) where `app` does not exist.
 * These helpers reproduce the same platform conventions so GUI and CLI share
 * one database file, one log dir, and one auth-state dir. main/paths.ts is
 * intentionally untouched (common code, GUI behaviour unchanged).
 */
import { join } from 'path'
import { homedir } from 'os'

/** Electron `app.getPath('userData')` equivalent. */
export function configDir(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === 'win32') {
    return join(env.APPDATA || join(homedir(), 'AppData', 'Roaming'), 'douxia')
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Application Support', 'douxia')
  }
  const xdg = env.XDG_CONFIG_HOME || join(homedir(), '.config')
  return join(xdg, 'douxia')
}

/** Electron `app.getPath('logs') + '/douxia'` equivalent (same sink file as the GUI). */
export function logDir(env: NodeJS.ProcessEnv = process.env): string {
  if (process.platform === 'win32') {
    // GUI: join(app.getPath('logs'), 'douxia') with getPath('logs') = %APPDATA%/douxia/logs
    return join(configDir(env), 'logs', 'douxia')
  }
  if (process.platform === 'darwin') {
    return join(homedir(), 'Library', 'Logs', 'douxia')
  }
  const state = env.XDG_STATE_HOME || join(homedir(), '.local', 'state')
  return join(state, 'douxia')
}

/** Default SQLite database path — same cold-start default as the GUI. */
export function defaultDbPath(env: NodeJS.ProcessEnv = process.env): string {
  return join(configDir(env), 'douxia.db')
}

/** Playwright storageState for CLI headless import / auth, per vendor. */
export function authStatePath(vendor: string, env: NodeJS.ProcessEnv = process.env): string {
  return join(configDir(env), 'cli-auth', `${vendor}.json`)
}
