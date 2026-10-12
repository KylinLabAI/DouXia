/**
 * Display-path resolution for generated knowledge-note records (TODO-011).
 *
 * A record persists the output root in `local_folder` and the written files as
 * paths relative to that root (`rel_paths`, `/`-separated). The UI must show
 * the COMPLETE path — the file name for single/brief notes, the note folder
 * for folder collections — so this helper joins the two at render time only.
 * Storage and generation logic stay untouched (task Scope → OUT).
 */

export interface NotePathSource {
  /** Output root the record was written under (absolute, native separators). */
  local_folder: string
  /** Written files relative to `local_folder` (`/`-separated by the writer). */
  rel_paths: string[]
  /** Note shape: `brief` | `single` | `folder`. */
  format: string
}

/** Join a relative path onto the folder using the folder's own separator style. */
function joinForDisplay(folder: string, rel: string): string {
  const sep = folder.includes('\\') && !folder.includes('/') ? '\\' : '/'
  const base = folder.replace(/[\\/]+$/, '')
  return `${base}${sep}${rel.replace(/[\\/]/g, sep)}`
}

/** Parent directory of a `/`-separated relative path; '' when at the root. */
function dirOf(rel: string): string {
  const idx = rel.lastIndexOf('/')
  return idx > 0 ? rel.slice(0, idx) : ''
}

/**
 * Full display path for one generated-note row:
 * - `single` / `brief` → complete file path (`local_folder` + first rel path)
 * - `folder`           → complete folder path (the directory holding the docs)
 * - no recorded files  → `local_folder` unchanged (legacy / defensive)
 */
export function noteDisplayPath(note: NotePathSource): string {
  const folder = note.local_folder || ''
  const first = Array.isArray(note.rel_paths) ? note.rel_paths[0] : undefined
  if (!folder || !first) return folder
  const rel = first.replace(/\\/g, '/')
  if (note.format === 'folder') {
    const dir = dirOf(rel)
    return dir ? joinForDisplay(folder, dir) : folder
  }
  return joinForDisplay(folder, rel)
}
