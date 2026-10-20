/**
 * TODO-018 build-time git commit wiring.
 *
 * `resolveGitCommit()` in electron.vite.config.ts is the single source of the
 * injected SHA: the main bundle bakes its result in as
 * `process.env.DOUXIA_GIT_COMMIT` at build/dev start. These tests pin the two
 * contract edges the injection relies on: inside a git checkout it returns the
 * real 40-char HEAD SHA, and outside one it degrades to 'unknown' instead of
 * throwing. The full chain (build → main → preload → About page) is covered
 * end-to-end by tests/about-version.e2e.spec.ts.
 */
import { describe, it, expect } from 'vitest'
import { execSync } from 'child_process'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { resolveGitCommit } from '../electron.vite.config'

const APP_ROOT = join(__dirname, '..')

describe('resolveGitCommit (TODO-018)', () => {
  it('returns the real HEAD SHA inside the git checkout, matching git itself', () => {
    const sha = resolveGitCommit(APP_ROOT)
    expect(sha).toMatch(/^[0-9a-f]{40}$/)
    const head = execSync('git rev-parse HEAD', {
      cwd: APP_ROOT,
      encoding: 'utf-8'
    }).trim()
    expect(sha).toBe(head)
  })

  it("degrades to 'unknown' outside a git checkout instead of throwing", () => {
    const dir = mkdtempSync(join(tmpdir(), 'douxia-nogit-'))
    try {
      expect(resolveGitCommit(dir)).toBe('unknown')
    } finally {
      rmSync(dir, { recursive: true, force: true })
    }
  })
})
