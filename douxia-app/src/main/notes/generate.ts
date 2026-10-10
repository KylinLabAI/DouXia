import { mkdirSync, writeFileSync } from 'fs'
import { createHash } from 'crypto'
import { dirname, join, normalize, relative } from 'path'
import { callAi } from '../ai-engine'
import { createGeneratedNote, getConversation, getSetting } from '../database'
import * as L from '../../shared/logger'
import { buildSystemPrompt, USER_TASK_INSTRUCTION } from './skill'
import { mergeConversations, mergedPromptText } from './merge'
import { syncNoteRepo, type GitSyncResult } from './git'

export const NOTE_KEYS = [
  'note_local_folder',
  'note_repo_url',
  'note_default_format',
  'note_git_auto_push',
  'note_subdir_by_topic'
] as const
export type NoteKey = (typeof NOTE_KEYS)[number]

export type NoteFormat = 'auto' | 'brief' | 'single' | 'folder'

export interface GenerateRequest {
  conversationIds: string[]
  format?: NoteFormat
  /** One-off output root (CLI `--out`); falls back to the `note_local_folder` setting. */
  overrideFolder?: string
}

export interface NoteManifestFile {
  rel_path: string
  content: string
}

export interface NoteManifest {
  title: string
  topic_slug: string
  files: NoteManifestFile[]
}

export interface GenerateResult {
  written: string[]
  format: string
  errors: string[]
  /** `generated_notes.id` of the run, when the record was persisted. */
  noteId?: number
  /** Result of the optional Git sync (null-ish when nothing was written). */
  git?: GitSyncResult
}

// Phase 1 only implements the single-doc flow (plan §9); brief/folder are Phase 2+.
const SINGLE_DOC_FORMATS: ReadonlySet<string | undefined> = new Set(['auto', 'single', undefined])

function sanitizeSlug(raw: string): string {
  const slug = (raw || '')
    .toLowerCase()
    .replace(/[^a-z0-9]+/g, '-')
    .replace(/^-+|-+$/g, '')
    .slice(0, 64)
  return slug || 'note'
}

// Accept fenced or prose-wrapped JSON: take the first '{' … last '}'.
// Phase 1 contract: exactly one file (multi-file output is Phase 2+ shapes).
function extractJsonObject(text: string): NoteManifest | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as any
    if (!parsed || typeof parsed !== 'object') return null
    if (typeof parsed.title !== 'string' || !Array.isArray(parsed.files)) return null
    if (parsed.files.length !== 1) return null
    const file = parsed.files[0]
    if (!file || typeof file.rel_path !== 'string' || typeof file.content !== 'string') return null
    return {
      title: parsed.title,
      topic_slug: typeof parsed.topic_slug === 'string' ? parsed.topic_slug : '',
      files: [{ rel_path: file.rel_path, content: file.content }]
    }
  } catch {
    return null
  }
}

// Reject absolute paths, drive letters and '..' traversal (plan §4.3).
function safeRelPath(relPath: string): string | null {
  const p = relPath.trim()
  if (!p) return null
  if (p.startsWith('/') || p.startsWith('\\')) return null
  if (/^[a-zA-Z]:/.test(p)) return null
  if (p.split(/[\\/]/).includes('..')) return null
  const norm = normalize(p).replace(/\\/g, '/')
  if (norm.startsWith('..') || norm.startsWith('/')) return null
  return norm.endsWith('.md') ? norm : `${norm}.md`
}

async function callAiForManifest(
  systemPrompt: string,
  userPrompt: string
): Promise<{ manifest: NoteManifest | null; raw: string }> {
  const first = await callAi(systemPrompt, userPrompt)
  const parsed = extractJsonObject(first.content)
  if (parsed) return { manifest: parsed, raw: first.content }
  L.warn('notes', 'generate: AI output not valid JSON, retrying once')
  const second = await callAi(systemPrompt, userPrompt)
  return { manifest: extractJsonObject(second.content), raw: second.content || first.content }
}

export async function generateNote(req: GenerateRequest): Promise<GenerateResult> {
  const format = req.format ?? 'auto'
  if (!SINGLE_DOC_FORMATS.has(format)) throw new Error('FORMAT_UNSUPPORTED')

  const folder = req.overrideFolder || getSetting('note_local_folder')
  if (!folder) throw new Error('NOTE_FOLDER_NOT_SET')

  const ids = [...new Set(req.conversationIds || [])]
  const found = ids.filter((id) => !!getConversation(id))
  const missing = ids.filter((id) => !found.includes(id))
  if (found.length === 0) throw new Error('CONVERSATION_NOT_FOUND')

  const start = Date.now()
  L.info('notes', 'generate: start', {
    conversations: found.length,
    missing: missing.length,
    format: 'single'
  })

  const merged = mergeConversations(found)
  const systemPrompt = buildSystemPrompt()
  const userPrompt = `${mergedPromptText(merged)}\n\n${USER_TASK_INSTRUCTION}`

  const { manifest, raw } = await callAiForManifest(systemPrompt, userPrompt)
  const written: string[] = []
  const errors: string[] = missing.map((id) => `CONVERSATION_NOT_FOUND: ${id}`)

  let title = merged[0]?.title || 'note'
  let topicSlug = ''

  if (!manifest) {
    // Plan §2 失败兜底 / §4.4: keep the AI's raw prose when it failed the JSON
    // contract (usually the near-miss note); fall back to the merged transcript
    // only when the model returned nothing usable.
    const fallbackName = `${sanitizeSlug(merged[0]?.title ?? 'note')}_raw.md`
    const target = join(folder, fallbackName)
    try {
      mkdirSync(folder, { recursive: true })
      writeFileSync(target, raw || userPrompt, 'utf-8')
      written.push(target)
      errors.push('AI_JSON_PARSE_FALLBACK')
      L.warn('notes', 'generate: fallback raw write', { target })
    } catch (err: any) {
      throw new Error(`WRITE_FAILED: ${err.message}`)
    }
  } else {
    // Unset ⇒ default true (plan §3), matching notes:config-get's NOTE_DEFAULTS.
    const subdirByTopic = (getSetting('note_subdir_by_topic') ?? 'true') === 'true'
    topicSlug = sanitizeSlug(manifest.topic_slug || manifest.title)
    title = manifest.title
    const baseDir = subdirByTopic ? join(folder, topicSlug) : folder

    try {
      mkdirSync(baseDir, { recursive: true })
    } catch (err: any) {
      throw new Error(`WRITE_FAILED: ${err.message}`)
    }

    for (const file of manifest.files) {
      const rel = safeRelPath(file.rel_path)
      if (!rel) {
        errors.push(`INVALID_REL_PATH: ${file.rel_path}`)
        L.warn('notes', 'generate: rejected unsafe rel_path', { rel_path: file.rel_path })
        continue
      }
      const target = join(baseDir, rel)
      try {
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, file.content, 'utf-8')
        written.push(target)
      } catch (err: any) {
        errors.push(`WRITE_FAILED: ${rel}: ${err.message}`)
      }
    }
  }

  // Phase 3 (plan §5/§2 step 6): index the run in `generated_notes` and, when
  // auto-push is configured, commit/push the files we just wrote. Both steps are
  // best-effort — the files on disk already exist, so a failure here surfaces in
  // `errors` instead of discarding the note.
  const postStart = Date.now()
  L.info('notes', 'generate: record/git start', {
    written: written.length,
    files_under_folder: folder
  })
  let noteId: number | undefined
  let git: GitSyncResult | undefined
  try {
    const relPaths = written.map((p) => relative(folder, p).replace(/\\/g, '/'))
    const record = createGeneratedNote({
      title,
      format: 'single',
      localFolder: folder,
      relPaths,
      sourceConversationIds: found,
      repoUrl: getSetting('note_repo_url') || null,
      // Design §5: snapshot of the *source conversations* (used by Phase 2's
      // outdated detection), not of the AI-produced file content.
      contentHash: createHash('sha256').update(mergedPromptText(merged)).digest('hex').slice(0, 16)
    })
    noteId = record.id

    if (written.length > 0) {
      git = await syncNoteRepo({ dir: folder, files: written, message: record.title })
      if (git.error) errors.push(git.error)
    }
    L.info('notes', 'generate: record/git done', {
      note_id: noteId,
      status: git?.error ? 'error' : 'ok',
      git_status: git ? (git.error ? 'error' : 'ok') : 'skipped',
      duration_ms: Date.now() - postStart
    })
  } catch (err: any) {
    L.warn('notes', 'generate: record/git failed', {
      error: err?.message,
      status: 'error',
      duration_ms: Date.now() - postStart
    })
    errors.push(`NOTE_RECORD_FAILED: ${err?.message}`)
  }

  L.info('notes', 'generate: done', {
    written: written.length,
    errors: errors.length,
    note_id: noteId ?? null,
    status: errors.length ? 'error' : 'ok',
    duration_ms: Date.now() - start
  })
  return { written, format: 'single', errors, noteId, git }
}
