import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { dirname, isAbsolute, join } from 'path'
import { tmpdir } from 'os'

import {
  SKILL_SYNC_EXCLUDED,
  SKILL_SYNC_WHITELIST,
  SkillSyncIncompleteError,
  defaultSkillSourceDir,
  syncSkillFromSource
} from '../src/main/notes/sync'

let root: string

/** Build an upstream-shaped source folder; `skip` omits entries. */
function makeSource(skip: string[] = []): string {
  const src = join(root, 'src-skill')
  mkdirSync(join(src, 'references'), { recursive: true })
  for (const rel of [...SKILL_SYNC_WHITELIST, ...SKILL_SYNC_EXCLUDED]) {
    if (skip.includes(rel)) continue
    const abs = join(src, rel)
    mkdirSync(dirname(abs), { recursive: true })
    writeFileSync(abs, `# ${rel}\n`)
  }
  return src
}

describe('syncSkillFromSource', () => {
  beforeEach(() => {
    root = mkdtempSync(join(tmpdir(), 'douxia-skill-sync-'))
  })

  afterEach(() => {
    rmSync(root, { recursive: true, force: true })
  })

  it('copies exactly the whitelist and reports the excluded entries as skipped', () => {
    const src = makeSource()
    const dest = join(root, 'dest')

    const result = syncSkillFromSource(src, dest)

    expect(result.missing).toEqual([])
    expect(result.copied).toEqual([...SKILL_SYNC_WHITELIST])
    expect(result.skipped).toEqual([...SKILL_SYNC_EXCLUDED])
    for (const rel of SKILL_SYNC_WHITELIST) {
      expect(readFileSync(join(dest, rel), 'utf-8')).toBe(`# ${rel}\n`)
    }
    // Never embedded, never copied — a richer upstream cannot widen the embed set.
    for (const rel of SKILL_SYNC_EXCLUDED) {
      expect(existsSync(join(dest, rel))).toBe(false)
    }
  })

  it('throws SkillSyncIncompleteError and writes nothing when a whitelist file is missing', () => {
    const src = makeSource(['references/visual-assets.md'])
    const dest = join(root, 'dest')

    let caught: unknown
    try {
      syncSkillFromSource(src, dest)
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(SkillSyncIncompleteError)
    expect((caught as SkillSyncIncompleteError).missing).toEqual(['references/visual-assets.md'])
    // The abort happens before mkdirSync, so not even an empty dest dir exists.
    expect(existsSync(dest)).toBe(false)
  })

  it('lists every missing whitelist file, not just the first', () => {
    const src = makeSource(['SKILL.md', 'references/single-doc-format.md'])
    expect(() => syncSkillFromSource(src, join(root, 'dest'))).toThrow(SkillSyncIncompleteError)
    try {
      syncSkillFromSource(src, join(root, 'dest'))
    } catch (err) {
      expect((err as SkillSyncIncompleteError).missing).toEqual([
        'SKILL.md',
        'references/single-doc-format.md'
      ])
    }
  })

  it('treats a directory-shaped whitelist entry as missing, not as a copyable file', () => {
    const src = makeSource(['SKILL.md'])
    // A directory named like a whitelist file passes a bare existsSync check
    // but cannot be copied — it must abort before anything is written.
    mkdirSync(join(src, 'SKILL.md'), { recursive: true })

    let caught: unknown
    try {
      syncSkillFromSource(src, join(root, 'dest'))
    } catch (err) {
      caught = err
    }

    expect(caught).toBeInstanceOf(SkillSyncIncompleteError)
    expect((caught as SkillSyncIncompleteError).missing).toEqual(['SKILL.md'])
    expect(existsSync(join(root, 'dest'))).toBe(false)
  })

  it('reports only the excluded entries that actually exist in the source', () => {
    const src = makeSource(['README.md', 'evals'])

    const result = syncSkillFromSource(src, join(root, 'dest'))

    expect(result.skipped).toEqual(['references/add_bottom_nav.py'])
  })

  it('rejects an empty source dir without creating the destination', () => {
    expect(() => syncSkillFromSource('   ', join(root, 'dest'))).toThrow(/source dir required/)
    expect(existsSync(join(root, 'dest'))).toBe(false)
  })

  it('creates the destination directory when it does not exist yet', () => {
    const dest = join(root, 'nested', 'not', 'yet', 'created')
    syncSkillFromSource(makeSource(), dest)
    expect(existsSync(join(dest, 'SKILL.md'))).toBe(true)
  })
})

describe('defaultSkillSourceDir', () => {
  it('is an absolute path ending in the create-knowledge-doc skill folder', () => {
    const dir = defaultSkillSourceDir()
    expect(isAbsolute(dir)).toBe(true)
    expect(dir.endsWith(join('skills', 'create-knowledge-doc'))).toBe(true)
  })
})

describe('skill sync whitelist contract', () => {
  it('is the five runtime assets and never silently broadens', () => {
    expect(SKILL_SYNC_WHITELIST).toEqual([
      'SKILL.md',
      'references/folder-based-guide-format.md',
      'references/simple-brief-doc-format.md',
      'references/single-doc-format.md',
      'references/visual-assets.md'
    ])
  })

  it('keeps the intentionally non-embedded upstream entries out of the whitelist', () => {
    for (const rel of SKILL_SYNC_EXCLUDED) {
      expect(SKILL_SYNC_WHITELIST).not.toContain(rel)
    }
  })
})
