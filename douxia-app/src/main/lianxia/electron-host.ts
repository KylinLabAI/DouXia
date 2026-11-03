/**
 * lianxia/electron-host.ts — Electron host access for lianxia modules.
 *
 * The lazy `require('electron')` mirrors `session.ts` `dataDir()` and
 * `config.ts` `userDataDir()` — it keeps this module (and everything importing
 * it) loadable outside Electron (unit tests, CLI), where the electron npm
 * package either fails to load or exports just the binary path. Kept as its
 * own tiny module so tests can mock the host seam through the module system.
 */

/** `app.getPath('userData')` inside Electron; empty string anywhere else. */
export function electronUserDataDir(): string {
  try {
    // eslint-disable-next-line @typescript-eslint/no-require-imports
    const electron = require('electron') as {
      app?: { getPath?: (name: string) => string }
    }
    const p = electron.app?.getPath?.('userData')
    return typeof p === 'string' && p.length > 0 ? p : ''
  } catch {
    return ''
  }
}
