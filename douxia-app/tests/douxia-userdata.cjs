const path = require('path')
const os = require('os')

// Resolve DouXia's userData dir — mirrors Electron's app.getPath('userData')
// after the app pins it to appData/douxia (see src/main/index.ts and
// src/main/paths.ts). One shared definition for all dev/diagnostic scripts so
// there is no second, divergent path literal.
//
// Electron appData per platform: win %APPDATA%, mac ~/Library/Application
// Support, linux $XDG_CONFIG_HOME (fallback ~/.config).
//
// Priority: DOUXIA_USER_DATA env override -> platform base + 'douxia'.
function douxiaUserDataDir() {
  const env = process.env.DOUXIA_USER_DATA
  if (env && env.trim()) return path.resolve(env.trim())
  let base
  if (process.platform === 'win32') {
    const ap = (process.env.APPDATA || '').trim()
    base = ap ? ap : path.join(os.homedir(), 'AppData', 'Roaming')
  } else if (process.platform === 'darwin') {
    base = path.join(os.homedir(), 'Library', 'Application Support')
  } else {
    // Electron/Chromium ignores non-absolute XDG dirs on Linux — fall back to ~/.config.
    const xdgConfig = (process.env.XDG_CONFIG_HOME || '').trim()
    base = xdgConfig && path.isAbsolute(xdgConfig) ? xdgConfig : path.join(os.homedir(), '.config')
  }
  return path.join(base, 'douxia')
}

module.exports = { douxiaUserDataDir }
