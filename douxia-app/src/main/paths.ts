/**
 * paths.ts — centralized resource-path resolution (contract §12).
 *
 * Every resource file belongs to exactly one of config / log / data / cache;
 * all paths derive from platform conventions via Electron's app.getPath().
 * No other module should hardcode platform-specific path literals.
 */
import { app } from 'electron'
import { join } from 'path'

/** Config + data dir (Electron userData; macOS ~/Library/Application Support/douxia, Windows %APPDATA%/douxia, Linux XDG). */
export function configDir(): string {
  return app.getPath('userData')
}

/** Log dir (platform logs dir + app subdir; macOS ~/Library/Logs/douxia, Windows %APPDATA%/douxia/logs, Linux XDG state). */
export function logDir(): string {
  // app.getPath('logs'): macOS ~/Library/Logs, Windows %APPDATA%/<name>/logs, Linux $XDG_STATE_HOME (fallback ~/.local/state)
  return join(app.getPath('logs'), 'douxia')
}

/** Cache dir (platform cache dir + app subdir). 'cache' is valid at runtime though absent from Electron's TS union. */
export function cacheDir(): string {
  return join(app.getPath('cache' as 'temp'), 'douxia')
}

/** Imported message attachments (images/videos) — persistent user data, kept
 *  next to the DB so a conversation stays complete offline (TODO-001). */
export function attachmentsDir(): string {
  return join(configDir(), 'attachments')
}

/** SQLite database file — default location. A user override via settings `db_path`
 *  (stored inside the DB itself) cannot be read before the DB is opened, so the
 *  default path always applies at cold start; `db:set-path` migrates the file. */
export function dbPath(): string {
  return join(configDir(), 'douxia.db')
}

/** User's Desktop directory (cross-platform: macOS ~/Desktop, Windows %USERPROFILE%/Desktop, Linux $XDG_DESKTOP_DIR). */
export function desktopPath(): string {
  return app.getPath('desktop')
}
