import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { createHash } from 'crypto'
import { dirname, join, relative } from 'path'
import { callAi } from '../ai-engine'
import { createGeneratedNote, updateGeneratedNote, getConversation, getSetting } from '../database'
import * as L from '../../shared/logger'
import { buildSystemPrompt, USER_TASK_INSTRUCTION, type PromptShape } from './skill'
import { mergeConversationList, mergedPromptText, type MergedConversation } from './merge'
import { syncNoteRepo, type GitSyncResult } from './git'
import {
  alignFolderTargets,
  isInsideRoot,
  prepareFiles,
  resolveShape,
  safeRelPath,
  sanitizeSlug,
  validateManifest,
  type NoteFormat,
  type NoteManifest,
  type NoteShape
} from './format'

export const NOTE_KEYS = [
  'note_local_folder',
  'note_repo_url',
  'note_default_format',
  'note_git_auto_push',
  'note_subdir_by_topic',
  // TODO-007: last-used create-knowledge-doc sync source ("" = use the default).
  'note_skill_source'
] as const
export type NoteKey = (typeof NOTE_KEYS)[number]

// Plan §3 defaults — single source shared by notes:config-get and generation,
// so an empty/unset setting can never resolve differently in the two paths.
export const NOTE_DEFAULTS: Record<NoteKey, string> = {
  note_local_folder: '',
  note_repo_url: '',
  note_default_format: 'auto',
  note_git_auto_push: 'false',
  note_subdir_by_topic: 'true',
  note_skill_source: ''
}

export type { NoteFormat, NoteManifest, NoteShape } from './format'

// Plan §12.4 progress events — injected via callback so generate.ts stays free
// of any BrowserWindow dependency: the IPC layer hands in a sender-backed
// callback (renderer receives `notes:on-progress`), the CLI omits it.
export type NoteProgressPhase = 'merge' | 'ai' | 'write' | 'git'

export interface NoteProgressEvent {
  phase: NoteProgressPhase
  /** Requested conversation ids the run covers (renderer keys its state on these). */
  ids: string[]
  done: number
  total: number
  label: string
}

const NOTE_PROGRESS_LABELS: Record<NoteProgressPhase, string> = {
  merge: '合并消息中…',
  ai: 'AI 生成中…',
  write: '写入文件中…',
  git: '提交 Git 中…'
}

function emitProgress(
  req: GenerateRequest,
  phase: NoteProgressPhase,
  ids: string[],
  done: number,
  total: number
): void {
  req.onProgress?.({ phase, ids, done, total, label: NOTE_PROGRESS_LABELS[phase] })
}

export interface GenerateRequest {
  conversationIds: string[]
  format?: NoteFormat
  /** One-off output root (CLI `--out`); falls back to the `note_local_folder` setting. */
  overrideFolder?: string
  /** Subdir (relative to the output root) the run MUST write into — regenerate
   *  reuses the one its record already points at (TODO-006 §3: no orphan files). */
  overrideSubdir?: string
  /** Record-relative rel_paths the run MUST overwrite in place (TODO-013: 重新生成
   *  原地覆写，不因模型改了文件名就在旁边另存新文件). */
  overrideRelPaths?: string[]
  /** Per-run override of the `note_git_auto_push` setting (plan §12.2 dialog switch). */
  autoPush?: boolean
  /** Existing `generated_notes.id` to UPDATE instead of inserting a new row (regenerate, plan §5 避免重复). */
  recordId?: number
  /** §12.4 progress sink (GUI IPC layer); absent for CLI runs. */
  onProgress?: (event: NoteProgressEvent) => void
}

export interface GenerateResult {
  written: string[]
  format: NoteShape
  errors: string[]
  /** `generated_notes.id` of the run, when the record was persisted. */
  noteId?: number
  /** Result of the optional Git sync (null-ish when nothing was written). */
  git?: GitSyncResult
  /** The conversation ids that actually existed (plan §6 — lets callers settle per-id state). */
  conversationIds: string[]
}

export interface PreviewResult {
  json: NoteManifest | null
  format: NoteShape
  errors: string[]
}

export interface BuildOutcome {
  manifest: NoteManifest | null
  shape: NoteShape
  raw: string
  errors: string[]
  /** The conversation ids that actually existed (history record source). */
  conversationIds: string[]
  /** Merged transcripts of those conversations (title/hash source — reused by generateNote). */
  merged: MergedConversation[]
}

/** What the AI round-trips produce; buildNoteManifest adds ids + merged text. */
interface AiOutcome {
  manifest: NoteManifest | null
  shape: NoteShape
  raw: string
  errors: string[]
}

const SUPPORTED_FORMATS: ReadonlySet<string> = new Set(['auto', 'brief', 'single', 'folder'])

// Accept fenced or prose-wrapped JSON: take the first '{' … last '}'.
function extractStructural(text: string): NoteManifest | null {
  const start = text.indexOf('{')
  const end = text.lastIndexOf('}')
  if (start < 0 || end <= start) return null
  try {
    const parsed = JSON.parse(text.slice(start, end + 1)) as any
    if (!parsed || typeof parsed !== 'object') return null
    if (typeof parsed.title !== 'string' || !Array.isArray(parsed.files)) return null
    if (parsed.files.length === 0) return null
    for (const file of parsed.files) {
      if (!file || typeof file.rel_path !== 'string' || typeof file.content !== 'string') return null
    }
    return {
      title: parsed.title,
      topic_slug: typeof parsed.topic_slug === 'string' ? parsed.topic_slug : '',
      format: typeof parsed.format === 'string' ? parsed.format : undefined,
      bottom_nav_required: parsed.bottom_nav_required === true,
      files: parsed.files.map((f: any) => ({ rel_path: f.rel_path as string, content: f.content as string }))
    }
  } catch {
    return null
  }
}

// Resolve the effective shape (plan §4.3) and enforce its rules (plan §4.3/§4.4)
// before anything reaches disk.
function parseManifest(
  text: string,
  requested: string
): { manifest: NoteManifest; shape: NoteShape } | null {
  const structural = extractStructural(text)
  if (!structural) return null
  const shape = resolveShape(requested, structural.format)
  const issues = validateManifest(structural, shape)
  if (issues.length > 0) {
    L.warn('notes', 'generate: manifest rejected for shape', { shape, issues })
    return null
  }
  return { manifest: { ...structural, format: shape }, shape }
}

async function callAiForManifest(
  systemPrompt: string,
  userPrompt: string,
  requested: string
): Promise<AiOutcome> {
  const first = await callAi(systemPrompt, userPrompt)
  const parsed = parseManifest(first.content, requested)
  if (parsed) {
    return { manifest: parsed.manifest, shape: parsed.shape, raw: first.content, errors: [] }
  }
  L.warn('notes', 'generate: AI output not valid for the requested format, retrying once')
  const second = await callAi(systemPrompt, userPrompt)
  const retry = parseManifest(second.content, requested)
  return {
    manifest: retry ? retry.manifest : null,
    shape: retry ? retry.shape : 'single',
    raw: second.content || first.content,
    errors: []
  }
}

// Plan §2/§4.2: merge the selected conversations, ask the model for the JSON
// manifest, resolve its shape and normalize every file (path safety + folder
// bottom navigation). No disk write happens here — `notes:preview` reuses it.
export async function buildNoteManifest(req: GenerateRequest): Promise<BuildOutcome> {
  const requested = (req.format ?? 'auto') as PromptShape
  if (!SUPPORTED_FORMATS.has(requested)) throw new Error('FORMAT_UNSUPPORTED')

  // One fetch per id: existence filter and the merged transcript come from the
  // same rows (previously getConversation ran 2×/id here + again in generateNote).
  const ids = [...new Set(req.conversationIds || [])]
  emitProgress(req, 'merge', ids, 0, ids.length)
  const conversations = ids
    .map((id) => getConversation(id))
    .filter((c): c is NonNullable<typeof c> => c !== null)
  if (conversations.length === 0) throw new Error('CONVERSATION_NOT_FOUND')
  const found = conversations.map((c) => c.id)
  const missing = ids.filter((id) => !found.includes(id))

  L.info('notes', 'buildNoteManifest: start', {
    conversations: found.length,
    missing: missing.length,
    format: requested
  })

  const merged = mergeConversationList(conversations)
  emitProgress(req, 'merge', ids, found.length, ids.length)
  const systemPrompt = buildSystemPrompt(requested)
  const userPrompt = `${mergedPromptText(merged)}\n\n${USER_TASK_INSTRUCTION}`

  emitProgress(req, 'ai', ids, 0, 1)
  const outcome = await callAiForManifest(systemPrompt, userPrompt, requested)
  emitProgress(req, 'ai', ids, 1, 1)
  const errors = missing.map((id) => `CONVERSATION_NOT_FOUND: ${id}`)
  if (!outcome.manifest) return { ...outcome, errors, conversationIds: found, merged }

  const prepared = prepareFiles(outcome.manifest, outcome.shape)
  errors.push(...prepared.errors)
  L.info('notes', 'buildNoteManifest: done', {
    format: outcome.shape,
    files: prepared.files.length,
    errors: errors.length
  })
  return {
    ...outcome,
    errors,
    conversationIds: found,
    merged,
    manifest: { ...outcome.manifest, format: outcome.shape, files: prepared.files }
  }
}

// Plan §6: `notes:preview` — same pipeline as generate, but nothing is written.
export async function previewNote(req: GenerateRequest): Promise<PreviewResult> {
  const outcome = await buildNoteManifest(req)
  if (!outcome.manifest) {
    return { json: null, format: outcome.shape, errors: [...outcome.errors, 'AI_JSON_PARSE_FALLBACK'] }
  }
  return { json: outcome.manifest, format: outcome.shape, errors: outcome.errors }
}

// TODO-013: 记录里的 rel_paths（相对笔记根目录）→ 绝对写入目标。不安全、
// 或落在 `root` 之外的直接丢弃：钉住旧文件名只是手段，绝不能把写入引到笔记
// 目录之外。
function resolvePinnedTargets(
  relPaths: string[] | undefined,
  folder: string,
  root: string
): string[] {
  if (!relPaths || relPaths.length === 0) return []
  const targets: string[] = []
  // win32 文件系统大小写不敏感，所以去重键用小写：否则 `Note.md` + `note.md`
  // 会被当成两个目标，写入时互相覆盖、清理时又漏掉一个。
  const seen = new Set<string>()
  let rejected = 0
  let duplicates = 0
  for (const raw of relPaths) {
    const rel = safeRelPath(raw)
    const target = rel ? join(folder, rel) : null
    if (!target || !isInsideRoot(root, target)) {
      rejected++
      L.warn('notes', 'generate: rejected pinned rel_path', { rel_path: raw })
      continue
    }
    const key = target.toLowerCase()
    if (seen.has(key)) {
      duplicates++
      continue
    }
    seen.add(key)
    targets.push(target)
  }
  if (rejected > 0 || duplicates > 0) {
    L.warn('notes', 'generate: pinned rel_paths partially dropped', {
      rejected,
      duplicates,
      requested: relPaths.length
    })
  }
  return targets
}

export async function generateNote(req: GenerateRequest): Promise<GenerateResult> {
  // Phase 3: the CLI `--out` wins over the configured folder.
  const folder = req.overrideFolder || getSetting('note_local_folder')
  if (!folder) throw new Error('NOTE_FOLDER_NOT_SET')

  const progressIds = [...new Set(req.conversationIds || [])]
  const start = Date.now()
  const outcome = await buildNoteManifest(req)
  const written: string[] = []
  const errors = [...outcome.errors]
  const shape = outcome.shape

  // Reuse the merged transcripts from the build (same rows, no re-query).
  const merged = outcome.merged
  let title = merged[0]?.title || 'note'

  // TODO-006 §3: regenerate pins the subdir its record already points at, so it
  // writes in place. A changed topic slug (or a flipped `note_subdir_by_topic`)
  // can then no longer leave the previous files on disk unreferenced.
  const pinnedDir = req.overrideSubdir ? join(folder, req.overrideSubdir) : null
  if (pinnedDir && pinnedDir !== folder) {
    L.info('notes', 'generate: writing in place', { subdir: req.overrideSubdir })
  }

  if (!outcome.manifest) {
    // Plan §2 失败兜底 / §4.4: keep the AI's raw prose when it failed the JSON
    // contract (usually the near-miss note); fall back to the merged transcript
    // only when the model returned nothing usable.
    const fallbackName = `${sanitizeSlug(title)}_raw.md`
    // TODO-013: 兜底写入同样覆写记录里那个文件，而不是在旁边再添一个
    // `<slug>_raw.md` —— 否则重新生成一次就多出一个孤儿文件。
    const target =
      resolvePinnedTargets(req.overrideRelPaths, folder, pinnedDir ?? folder)[0] ??
      join(pinnedDir ?? folder, fallbackName)
    emitProgress(req, 'write', progressIds, 0, 1)
    try {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, outcome.raw || mergedPromptText(merged), 'utf-8')
      written.push(target)
      errors.push('AI_JSON_PARSE_FALLBACK')
      L.warn('notes', 'generate: fallback raw write', { target })
    } catch (err: any) {
      throw new Error(`WRITE_FAILED: ${err.message}`)
    }
    emitProgress(req, 'write', progressIds, 1, 1)
  } else {
    // Unset/empty ⇒ default true (plan §3) — same resolution as notes:config-get.
    const subdirByTopic = (getSetting('note_subdir_by_topic') || NOTE_DEFAULTS.note_subdir_by_topic) === 'true'
    const topicSlug = sanitizeSlug(outcome.manifest.topic_slug || outcome.manifest.title)
    title = outcome.manifest.title
    const baseDir = pinnedDir ?? (subdirByTopic ? join(folder, topicSlug) : folder)

    try {
      mkdirSync(baseDir, { recursive: true })
    } catch (err: any) {
      throw new Error(`WRITE_FAILED: ${err.message}`)
    }

    // `rel_path` was already normalized + made absolute-relative by prepareFiles.
    const files = outcome.manifest.files
    // TODO-013: 钉住记录里已落盘的文件 —— 本轮模型改了名的文件覆写它的前身，
    // 而不是在旁边另存一个新文件。数量对不上时，配不上的旧文件随后删除，
    // 不留「记录已改指新名、旧文件却还躺在盘上」的无主文件。
    const pinnedTargets = resolvePinnedTargets(req.overrideRelPaths, folder, baseDir)
    const pinnedRels = pinnedTargets.map((t) => relative(baseDir, t).replace(/\\/g, '/'))
    const alignment = alignFolderTargets(
      files.map((f) => f.rel_path),
      pinnedRels
    )
    if (pinnedTargets.length > 0) {
      L.info('notes', 'generate: pinned file targets', {
        pinned: pinnedTargets.length,
        aligned: alignment.filter((a) => a !== null).length
      })
    }

    emitProgress(req, 'write', progressIds, 0, files.length)
    let processed = 0
    for (let i = 0; i < files.length; i++) {
      const file = files[i]
      const pinIndex = alignment[i]
      const target = pinIndex === null ? join(baseDir, file.rel_path) : pinnedTargets[pinIndex]
      try {
        mkdirSync(dirname(target), { recursive: true })
        writeFileSync(target, file.content, 'utf-8')
        written.push(target)
      } catch (err: any) {
        errors.push(`WRITE_FAILED: ${file.rel_path}: ${err.message}`)
      }
      emitProgress(req, 'write', progressIds, ++processed, files.length)
    }

    // TODO-013: 只有「本轮压根没被分配到任何文件」的旧记录文件才删 —— 记录马上
    // 就会改指向新文件名，留着它就变成既不在记录里、也没有新内容的无主文件。
    // 判据是 alignment 而不是写入是否成功：被分配到的文件哪怕这次写失败了也必须
    // 留在盘上（宁可留下旧文件，不可丢数据），否则它的旧内容会随记录改指而彻底丢失。
    if (written.length > 0 && pinnedTargets.length > 0) {
      const assigned = new Set(alignment.filter((a): a is number => a !== null))
      const writtenSet = new Set(written)
      let removed = 0
      let skippedFailed = 0
      for (let i = 0; i < pinnedTargets.length; i++) {
        const pinned = pinnedTargets[i]
        if (assigned.has(i) || writtenSet.has(pinned) || !existsSync(pinned)) {
          // 被分配但写失败的旧文件留盘，只记一笔，免得排查时以为清理漏了。
          if (assigned.has(i) && !writtenSet.has(pinned)) skippedFailed++
          continue
        }
        try {
          rmSync(pinned, { force: false })
          removed++
        } catch (err: any) {
          errors.push(
            `STALE_CLEANUP_FAILED: ${relative(folder, pinned).replace(/\\/g, '/')}: ${err.message}`
          )
          L.warn('notes', 'generate: stale pinned file kept', {
            file: relative(folder, pinned),
            error: err?.message
          })
        }
      }
      L.info('notes', 'generate: stale pinned files cleaned', {
        removed,
        kept_failed_writes: skippedFailed,
        pinned: pinnedTargets.length
      })
    } else if (pinnedTargets.length > 0) {
      L.info('notes', 'generate: stale cleanup skipped, nothing written', {
        pinned: pinnedTargets.length
      })
    }
  }

  // Phase 3 (plan §5/§2 step 6): index the run in `generated_notes` and, when
  // auto-push is configured, commit/push the files we just written. Both steps
  // are best-effort — the files on disk already exist, so a failure here
  // surfaces in `errors` instead of discarding the note.
  const postStart = Date.now()
  L.info('notes', 'generate: record/git start', {
    written: written.length,
    files_under_folder: folder
  })
  let noteId: number | undefined
  let git: GitSyncResult | undefined
  try {
    if (written.length === 0) {
      // Nothing reached disk — no history row (file-less rows would pollute
      // the list/badge counts) and no git run; `errors` already carries why.
      L.warn('notes', 'generate: nothing written, skipping record/git', {
        errors: errors.length
      })
    } else {
      const relPaths = written.map((p) => relative(folder, p).replace(/\\/g, '/'))
      const recordData = {
        title,
        format: shape,
        localFolder: folder,
        relPaths,
        sourceConversationIds: outcome.conversationIds,
        repoUrl: getSetting('note_repo_url') || null,
        // Design §5: snapshot of the *source conversations* (used by outdated
        // detection), not of the AI-produced file content.
        contentHash: createHash('sha256').update(mergedPromptText(merged)).digest('hex').slice(0, 16)
      }
      // Regenerate UPDATEs the existing row (plan §5 避免重复); fresh runs insert.
      // If the row vanished mid-flight (deleted while the AI was working) the
      // update returns null — fall back to an insert so the writes stay
      // tracked; the row is gone, so this cannot create a duplicate.
      const record = req.recordId
        ? updateGeneratedNote(req.recordId, recordData) ?? createGeneratedNote(recordData)
        : createGeneratedNote(recordData)
      noteId = record?.id

      emitProgress(req, 'git', progressIds, 0, 1)
      git = await syncNoteRepo({
        dir: folder,
        files: written,
        message: record?.title ?? title,
        autoPush: req.autoPush
      })
      emitProgress(req, 'git', progressIds, 1, 1)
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
    format: shape,
    written: written.length,
    errors: errors.length,
    note_id: noteId ?? null,
    status: errors.length ? 'error' : 'ok',
    duration_ms: Date.now() - start
  })
  return { written, format: shape, errors, noteId, git, conversationIds: outcome.conversationIds }
}
