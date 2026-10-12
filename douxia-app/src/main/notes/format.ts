import { basename, dirname, isAbsolute, normalize, relative } from 'path'
import { createHash } from 'crypto'
import * as L from '../../shared/logger'

// knowledge-note-generation.md §4.3 (设计文档；原计划文档已删除): the three skill shapes plus the
// `auto` request value that defers the choice to the model's Core Decision.
export type NoteShape = 'brief' | 'single' | 'folder'
export type NoteFormat = 'auto' | NoteShape

export interface NoteManifestFile {
  rel_path: string
  content: string
}

export interface NoteManifest {
  title: string
  topic_slug: string
  files: NoteManifestFile[]
  format?: string
  bottom_nav_required?: boolean
}

export const NOTE_SHAPES: readonly NoteShape[] = ['brief', 'single', 'folder']

export function isNoteShape(value: unknown): value is NoteShape {
  return typeof value === 'string' && (NOTE_SHAPES as readonly string[]).includes(value)
}

export function sanitizeSlug(raw: string): string {
  const slug = (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  if (slug) return slug
  // A CJK-only title (this product's norm) strips to nothing; falling back to
  // a constant 'note' would collapse every such note into one `note/` topic
  // dir and make raw-fallback writes overwrite each other. Hash the original
  // text so the same title stays deterministic while different titles differ.
  if (raw && /[\u0080-\uFFFF]/.test(raw)) {
    return `note-${createHash('sha256').update(raw).digest('hex').slice(0, 8)}`
  }
  return 'note'
}

// Reject absolute paths, drive letters and '..' traversal (plan §4.3/§10).
export function safeRelPath(relPath: string): string | null {
  const p = (relPath || '').trim()
  if (!p) return null
  if (p.startsWith('/') || p.startsWith('\\')) return null
  if (/^[a-zA-Z]:/.test(p)) return null
  if (p.split(/[\\/]/).includes('..')) return null
  const norm = normalize(p).replace(/\\/g, '/')
  if (norm.startsWith('..') || norm.startsWith('/')) return null
  return norm.endsWith('.md') ? norm : `${norm}.md`
}

// TODO-006 §1: is `full` (resolved from a recorded rel_path) still inside `root`?
// Decided on the RELATIVE form, never on a separator-prefixed string compare:
// `path.resolve` returns backslashes on win32, so `full.startsWith(root + '/')`
// was false for every valid path there. Exported (not inlined in ipc.ts) so the
// win32 semantics are unit-testable on any host.
export function isInsideRoot(root: string, full: string): boolean {
  const rel = relative(root, full)
  return !rel.startsWith('..') && !isAbsolute(rel)
}

// Plan §4.3: an explicit request wins; `auto` follows the format the model
// declared (skill "Core Decision") — the system prompt carries all three
// format references in that case so one round is enough. No declared/known
// format falls back to the single-doc shape.
export function resolveShape(requested: string, manifestFormat?: string | null): NoteShape {
  if (isNoteShape(requested)) return requested
  return isNoteShape(manifestFormat) ? manifestFormat : 'single'
}

const NUM_FILE_RE = /^(\d{2})-.*\.md$/
const README_RE = /^readme\.md$/i

// Shape rules enforced on the AI answer before anything touches disk.
export function validateManifest(manifest: NoteManifest, shape: NoteShape): string[] {
  const files = Array.isArray(manifest.files) ? manifest.files : []
  if (shape === 'folder') {
    // Plan §4.3: README.md and the numbered documents are ROOT files of the
    // folder. Match on sanitized root-level rel_paths — a basename match would
    // let `../README.md` (dropped later by prepareFiles) or `sub/README.md`
    // satisfy the requirement while the root README never exists.
    const issues: string[] = []
    const rootPaths = files
      .map((f) => safeRelPath((f.rel_path || '').replace(/\\/g, '/')))
      .filter((p): p is string => !!p)
      .filter((p) => dirname(p) === '.')
    if (!rootPaths.some((p) => README_RE.test(p))) issues.push('FOLDER_README_MISSING')
    if (!rootPaths.some((p) => NUM_FILE_RE.test(p))) issues.push('FOLDER_NUMBERED_DOC_MISSING')
    return issues
  }
  return files.length === 1 ? [] : [`${shape.toUpperCase()}_SINGLE_FILE_ONLY`]
}

// TODO-013: 重新生成时把「本轮模型给出的文件名」和「记录里已落盘的文件名」
// 一一配对，让改名后的文件覆写它的前身，而不是在旁边另存一个新文件。
// 两侧都用相对于同一个根目录的 rel_path，按 README / 编号文档 / 其余分桶
// 逐一配对；桶内配不上的余量再按到达顺序兜底配对，所以数量一致时总能得到
// 一个完全匹配（双射）。返回值与 `manifestPaths` 下标对齐，值是它应占用的
// `pinnedNames` 下标，null 表示按模型给的名字新写一个文件。
export function alignFolderTargets(
  manifestPaths: string[],
  pinnedNames: string[]
): (number | null)[] {
  const aligned: (number | null)[] = manifestPaths.map(() => null)
  if (pinnedNames.length === 0) return aligned

  const bucketIndexes = (paths: string[]): number[][] => {
    const readme: number[] = []
    const numbered: number[] = []
    const other: number[] = []
    paths.forEach((p, i) => {
      const name = basename(p)
      const rootLevel = dirname(p) === '.'
      if (rootLevel && README_RE.test(name)) readme.push(i)
      else if (rootLevel && NUM_FILE_RE.test(name)) numbered.push(i)
      else other.push(i)
    })
    // 编号文档按文件名排序配对 —— 格式定义的是序列，不是到达顺序。
    numbered.sort((a, b) => (paths[a] < paths[b] ? -1 : paths[a] > paths[b] ? 1 : 0))
    return [readme, numbered, other]
  }

  const [manReadme, manNumbered, manOther] = bucketIndexes(manifestPaths)
  const [pinReadme, pinNumbered, pinOther] = bucketIndexes(pinnedNames)
  const zip = (a: number[], b: number[]) => {
    for (let i = 0; i < Math.min(a.length, b.length); i++) aligned[a[i]] = b[i]
  }
  zip(manReadme, pinReadme)
  zip(manNumbered, pinNumbered)
  zip(manOther, pinOther)

  // 余量兜底：数量一致时这一步保证双射，不会留下配不上对的旧文件。
  const used = new Set(aligned.filter((v): v is number => v !== null))
  zip(
    aligned.map((v, i) => (v === null ? i : -1)).filter((i) => i >= 0),
    pinnedNames.map((_, i) => (used.has(i) ? -1 : i)).filter((i) => i >= 0)
  )
  return aligned
}

const NAV_MARK = '|:---|---:|'
const H1_RE = /^#\s+(.+?)\s*$/
const FM_TITLE_RE = /^title:\s*"?([^"\n]+)"?\s*$/
const MINOR = new Set([
  'and', 'or', 'of', 'the', 'a', 'an', 'in', 'on', 'to', 'for', 'with',
  'vs', 'at', 'by', 'from', 'nor', 'but', 'per'
])

// Port of add_bottom_nav.py::titlecase (minor words stay lowercase).
function titlecase(s: string): string {
  const out: string[] = []
  const words = s.split(/\s+/)
  for (let i = 0; i < words.length; i++) {
    const w = words[i]
    if (!w) continue
    if (w.includes('-')) {
      const parts = w.split('-').map((p, j) =>
        j > 0 && MINOR.has(p.toLowerCase()) ? p.toLowerCase() : p.charAt(0).toUpperCase() + p.slice(1).toLowerCase()
      )
      out.push(parts.join('-'))
    } else if (i > 0 && MINOR.has(w.toLowerCase())) {
      out.push(w.toLowerCase())
    } else {
      out.push(w.charAt(0).toUpperCase() + w.slice(1).toLowerCase())
    }
  }
  return out.join(' ')
}

// Display title: H1 heading, else front-matter title, else the filename.
export function displayTitle(content: string, relPath: string): string {
  const lines = content.split(/\r?\n/)
  for (const line of lines) {
    const m = H1_RE.exec(line)
    if (m) return m[1]
  }
  if (lines[0] && lines[0].trim() === '---') {
    for (const line of lines.slice(1)) {
      if (line.trim() === '---') break
      const m = FM_TITLE_RE.exec(line)
      if (m) return titlecase(m[1])
    }
  }
  const stem = basename(relPath).replace(/\.md$/i, '')
  return titlecase(stem.replace(/^\d+-/, ''))
}

// Port of add_bottom_nav.py::nav_row. The Python reference crashes on a lone
// numbered document (both neighbours are None); here both links point to the
// README, which is what the format's first/last rules compose to.
export function navRow(
  prev: { file: string; title: string } | null,
  next: { file: string; title: string } | null
): string {
  if (!prev && !next) return '| [← Back to README](README.md) | [Back to README →](README.md) |'
  if (!prev) return `| [← Back to README](README.md) | [Next: ${next!.title} →](${next!.file}) |`
  if (!next) return `| [← Previous: ${prev.title}](${prev.file}) | [Back to README →](README.md) |`
  return `| [← Previous: ${prev.title}](${prev.file}) | [Next: ${next.title} →](${next.file}) |`
}

function appendNav(content: string, prev: { file: string; title: string } | null, next: { file: string; title: string } | null): string {
  const row = navRow(prev, next)
  return `${content.replace(/\s+$/, '')}\n\n---\n\n${row}\n${NAV_MARK}\n`
}

export interface PreparedFiles {
  files: NoteManifestFile[]
  errors: string[]
}

// Normalize every rel_path (plan §4.4) and, for the folder shape, append the
// bottom-navigate block to each numbered document — the in-process equivalent
// of the skill's add_bottom_nav.py (same file selection, same titles, same
// README round-trip, same idempotency marker).
export function prepareFiles(manifest: NoteManifest, shape: NoteShape): PreparedFiles {
  const files: NoteManifestFile[] = []
  const errors: string[] = []
  for (const file of manifest.files) {
    const rel = safeRelPath(file.rel_path)
    if (!rel) {
      errors.push(`INVALID_REL_PATH: ${file.rel_path}`)
      L.warn('notes', 'format: rejected unsafe rel_path', { rel_path: file.rel_path })
      continue
    }
    files.push({ rel_path: rel, content: file.content })
  }

  if (shape !== 'folder') return { files, errors }

  const sequence = files
    .map((f) => ({ file: f, name: basename(f.rel_path) }))
    .filter((f) => dirname(f.file.rel_path) === '.' && NUM_FILE_RE.test(f.name))
    .sort((a, b) => (a.name < b.name ? -1 : a.name > b.name ? 1 : 0))

  const titles = sequence.map((f) => ({
    file: f.name,
    title: displayTitle(f.file.content, f.name)
  }))

  let added = 0
  sequence.forEach((entry, i) => {
    if (entry.file.content.includes(NAV_MARK)) return
    entry.file.content = appendNav(entry.file.content, i > 0 ? titles[i - 1] : null, i < sequence.length - 1 ? titles[i + 1] : null)
    added++
  })

  L.info('notes', 'format: bottom navigation applied', {
    shape,
    numbered_docs: sequence.length,
    nav_added: added
  })
  return { files, errors }
}
