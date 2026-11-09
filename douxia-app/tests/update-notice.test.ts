/**
 * UpdateNotice renderer contract (plan T4 / §6.5).
 *
 * The forced-update notice must be a TRUE modal (role=dialog + aria-modal,
 * no "稍后" escape hatch), both notices carry release notes ("查看更新日志")
 * and a progressbar role while downloading, and every version comparison in
 * the renderer goes through the pure semver-lite comparator (the SDK's native
 * compareVersions cannot be imported in the renderer bundle). The component
 * is pinned via static template assertions (repo pattern: no @vue/test-utils
 * in this suite) plus unit tests of the comparator itself.
 */
import { describe, it, expect } from 'vitest'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import { compareVersionStrings } from '../src/shared/semver'

const APP_ROOT = join(__dirname, '..')
const notice = readFileSync(join(APP_ROOT, 'src/renderer/src/components/UpdateNotice.vue'), 'utf8')
const about = readFileSync(join(APP_ROOT, 'src/renderer/src/views/About.vue'), 'utf8')

describe('UpdateNotice forced-update modal (§6.5)', () => {
  it('renders role=dialog + aria-modal when forced, role=status otherwise', () => {
    expect(notice).toMatch(/:role="force \? 'dialog' : 'status'"/)
    expect(notice).toMatch(/:aria-modal="force \? 'true' : undefined"/)
  })

  it('renders NO 稍后 button for forced updates (not merely disabled)', () => {
    expect(notice).toMatch(/<el-button v-if="!force"[^>]*@click="dismiss">稍后<\/el-button>/)
    expect(notice).not.toMatch(/<el-button[^>]*:disabled="force"[^>]*>稍后/)
  })

  it('carries the release notes behind a 查看更新日志 toggle', () => {
    expect(notice).toMatch(/查看更新日志/)
    expect(notice).toMatch(/releaseNotes/)
  })

  it('exposes a progressbar role while downloading', () => {
    expect(notice).toMatch(/role="progressbar"/)
    expect(notice).toMatch(/aria-valuemin="0"/)
    expect(notice).toMatch(/aria-valuemax="100"/)
    expect(notice).toMatch(/:aria-valuenow="progress"/)
  })
})

describe('renderer downgrade guards (L55)', () => {
  it('UpdateNotice ignores a pushed optional version that is not strictly newer', () => {
    expect(notice).toMatch(/compareVersionStrings\(u\.version as string, running\) <= 0/)
    // Server-forced upgrades bypass the guard (fail-open on probe errors too).
    expect(notice).toMatch(/!u\.isForceUpgrade/)
    expect(notice).toMatch(/\.catch\(\(\) => applyUpdate\(u\)\)/)
  })

  it('About treats a non-newer offered version as up-to-date', () => {
    expect(about).toMatch(/compareVersionStrings\(offered, appVersion\.value\) <= 0/)
  })
})

describe('compareVersionStrings (semver-lite, renderer-safe)', () => {
  it('orders major > minor > patch', () => {
    expect(compareVersionStrings('2.0.0', '1.9.9')).toBe(1)
    expect(compareVersionStrings('1.1.0', '1.0.9')).toBe(1)
    expect(compareVersionStrings('1.0.1', '1.0.0')).toBe(1)
    expect(compareVersionStrings('1.0.0', '2.0.0')).toBe(-1)
  })

  it('treats equal versions as equal and tolerates a v-prefix', () => {
    expect(compareVersionStrings('v1.2.3', '1.2.3')).toBe(0)
    expect(compareVersionStrings('1.2', '1.2.0')).toBe(0)
  })

  it('sorts pre-releases before their release', () => {
    expect(compareVersionStrings('1.2.3-rc.1', '1.2.3')).toBe(-1)
    expect(compareVersionStrings('1.2.3', '1.2.3-rc.1')).toBe(1)
    expect(compareVersionStrings('1.2.3-rc.1', '1.2.3-rc.2')).toBe(-1)
  })
})
