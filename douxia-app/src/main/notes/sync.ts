/**
 * create-knowledge-doc skill sync (TODO-007).
 *
 * The app ships a hand-copied snapshot of the upstream skill; this module lets
 * the user refresh that copy from any local folder. Only the explicit whitelist
 * below is copied — `README.md`, `references/add_bottom_nav.py` and `evals/` are
 * deliberately NOT runtime assets (TODO-007 Context), so a richer upstream folder
 * can never silently broaden what the app embeds.
 *
 * The target is the writable `userData` copy read first by notes/skill.ts, never
 * the bundled snapshot (read-only inside app.asar). A source missing any
 * whitelist file throws *before* a single byte is written, so a half-synced copy
 * can never shadow the shipped fallback.
 */
import { cpSync, existsSync, mkdirSync, statSync } from 'fs'
import { homedir } from 'os'
import { join } from 'path'
import * as L from '../../shared/logger'
import { getSkillWriteDir, invalidateSkillCache } from './skill'

/** Whitelist entries must be readable *files* — a directory (or a dangling link)
 *  would otherwise pass an existsSync pre-check and blow up mid-copy, leaving a
 *  half-synced copy behind. statSync follows symlinks, so a link to a real file
 *  is still accepted. */
function isRegularFile(abs: string): boolean {
  try {
    return statSync(abs).isFile()
  } catch {
    return false
  }
}

/** Files copied from the source folder. Order is stable for logs and messages. */
export const SKILL_SYNC_WHITELIST: readonly string[] = [
  'SKILL.md',
  'references/folder-based-guide-format.md',
  'references/simple-brief-doc-format.md',
  'references/single-doc-format.md',
  'references/visual-assets.md'
]

/** Upstream entries that are never embedded — reported as skipped, never copied. */
export const SKILL_SYNC_EXCLUDED: readonly string[] = [
  'README.md',
  'references/add_bottom_nav.py',
  'evals'
]

/** `~`-relative default source folder (TODO-007). `~` = os.homedir(). */
export const DEFAULT_SKILL_SOURCE_REL = join(
  'dev',
  'KylinLab.Tech',
  'KylinContent',
  'kylin_notes',
  'skills',
  'create-knowledge-doc'
)

export function defaultSkillSourceDir(): string {
  return join(homedir(), DEFAULT_SKILL_SOURCE_REL)
}

export interface SkillSyncResult {
  /** Whitelist files written, source-relative paths. */
  copied: string[]
  /** Excluded entries that exist in the source folder and were not copied. */
  skipped: string[]
  /** Always empty on success — a non-empty value throws instead. */
  missing: string[]
}

/** Source folder lacks one or more whitelist files. Nothing was written. */
export class SkillSyncIncompleteError extends Error {
  readonly code = 'SKILL_SOURCE_INCOMPLETE'
  readonly missing: string[]
  constructor(missing: string[]) {
    super(missing.join(', '))
    this.name = 'SkillSyncIncompleteError'
    this.missing = missing
  }
}

/**
 * Copy the whitelist from `sourceDir` into the writable skill dir.
 *
 * @param sourceDir user-supplied local folder holding the upstream skill
 * @param destDir test override; defaults to `getSkillWriteDir()`
 * @throws SkillSyncIncompleteError when any whitelist file is absent in the source
 */
export function syncSkillFromSource(sourceDir: string, destDir?: string): SkillSyncResult {
  const t0 = Date.now()
  const src = (sourceDir || '').trim()
  const base = { source_dir: src }

  if (!src) {
    L.warn('notes', 'skill sync: empty source dir', { ...base, status: 'error', error: 'INVALID_INPUT' })
    throw new Error('source dir required')
  }

  L.info('notes', 'skill sync: start', base)

  const missing = SKILL_SYNC_WHITELIST.filter((rel) => !isRegularFile(join(src, rel)))
  if (missing.length > 0) {
    L.warn('notes', 'skill sync: source incomplete, nothing written', {
      ...base,
      missing: missing.join(','),
      duration_ms: Date.now() - t0,
      status: 'error',
      error: 'SKILL_SOURCE_INCOMPLETE'
    })
    throw new SkillSyncIncompleteError(missing)
  }

  const dest = (destDir || getSkillWriteDir() || '').trim()
  if (!dest) {
    L.warn('notes', 'skill sync: no writable skill dir', {
      ...base,
      duration_ms: Date.now() - t0,
      status: 'error',
      error: 'SKILL_SYNC_FAILED'
    })
    throw new Error('writable skill dir unavailable')
  }

  mkdirSync(dest, { recursive: true })
  const copied: string[] = []
  for (const rel of SKILL_SYNC_WHITELIST) {
    // dereference: sync copies *bytes*, never a link — a symlinked whitelist
    // entry must not leave a live pointer into the user's filesystem sitting in
    // userData where the prompt loader would follow it later.
    cpSync(join(src, rel), join(dest, rel), { dereference: true })
    copied.push(rel)
  }

  // Notes/skill.ts caches prompt bytes in memory — drop them so the very next
  // generation runs on the freshly synced skill.
  invalidateSkillCache()

  const skipped = SKILL_SYNC_EXCLUDED.filter((rel) => existsSync(join(src, rel)))
  L.info('notes', 'skill sync: done', {
    ...base,
    dest_dir: dest,
    copied: copied.length,
    skipped: skipped.length,
    duration_ms: Date.now() - t0,
    status: 'success'
  })
  return { copied, skipped, missing: [] }
}
