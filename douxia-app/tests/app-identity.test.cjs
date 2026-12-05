/**
 * TODO-039 runtime identity contract — no npm dependencies needed.
 *
 * Run: node --test tests/app-identity.test.cjs
 * Pins the DouXia dev-runtime name, its position before data/window setup, and
 * the packaging/localized-title/data-path values this change must not alter.
 */
const test = require('node:test')
const assert = require('node:assert/strict')
const fs = require('node:fs')
const path = require('node:path')

const APP_ROOT = path.join(__dirname, '..')
const read = (rel) => fs.readFileSync(path.join(APP_ROOT, rel), 'utf8')

test('package and packaging identity agree on DouXia', () => {
  const pkg = JSON.parse(read('package.json'))
  assert.equal(pkg.productName, 'DouXia')
  assert.equal(pkg.name, 'douxia')

  const builder = read('electron-builder.yml')
  assert.match(builder, /^productName: DouXia$/m)
  assert.match(builder, /^  shortcutName: DouXia$/m)
})

test('app name is set before userData pinning, instance lock and window creation', () => {
  const src = read('src/main/index.ts')
  const setNameAt = src.indexOf("app.setName('DouXia')")
  assert.notEqual(setNameAt, -1, 'main process must set the runtime app name')

  for (const marker of [
    "app.setPath('userData'",
    'app.requestSingleInstanceLock()',
    'new BrowserWindow('
  ]) {
    const at = src.indexOf(marker)
    assert.ok(at > setNameAt, `${marker} must come after app.setName`)
  }
  assert.match(src, /setAppUserModelId\('com\.douxia\.app'\)/)
})

test('localized window title and user-data path remain unchanged', () => {
  const src = read('src/main/index.ts')
  assert.match(src, /title: '豆匣'/)
  assert.match(src, /join\(app\.getPath\('appData'\), 'douxia'\)/)
})
