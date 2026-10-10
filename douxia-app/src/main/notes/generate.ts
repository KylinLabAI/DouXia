import { mkdirSync, writeFileSync } from 'fs'
import { dirname, join } from 'path'
import { callAi } from '../ai-engine'
import { getConversation, getSetting } from '../database'
import * as L from '../../shared/logger'
import { buildSystemPrompt, USER_TASK_INSTRUCTION, type PromptShape } from './skill'
import { mergeConversations, mergedPromptText } from './merge'
import {
  prepareFiles,
  resolveShape,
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
  'note_subdir_by_topic'
] as const
export type NoteKey = (typeof NOTE_KEYS)[number]

export type { NoteFormat, NoteManifest, NoteShape } from './format'

export interface GenerateRequest {
  conversationIds: string[]
  format?: NoteFormat
}

export interface GenerateResult {
  written: string[]
  format: NoteShape
  errors: string[]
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
): Promise<BuildOutcome> {
  const first = await callAi(systemPrompt, userPrompt)
  const parsed = parseManifest(first.content, requested)
  if (parsed) return { manifest: parsed.manifest, shape: parsed.shape, raw: first.content, errors: [] }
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

  const ids = [...new Set(req.conversationIds || [])]
  const found = ids.filter((id) => !!getConversation(id))
  const missing = ids.filter((id) => !found.includes(id))
  if (found.length === 0) throw new Error('CONVERSATION_NOT_FOUND')

  L.info('notes', 'buildNoteManifest: start', {
    conversations: found.length,
    missing: missing.length,
    format: requested
  })

  const merged = mergeConversations(found)
  const systemPrompt = buildSystemPrompt(requested)
  const userPrompt = `${mergedPromptText(merged)}\n\n${USER_TASK_INSTRUCTION}`

  const outcome = await callAiForManifest(systemPrompt, userPrompt, requested)
  const errors = missing.map((id) => `CONVERSATION_NOT_FOUND: ${id}`)
  if (!outcome.manifest) return { ...outcome, errors }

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

export async function generateNote(req: GenerateRequest): Promise<GenerateResult> {
  const folder = getSetting('note_local_folder')
  if (!folder) throw new Error('NOTE_FOLDER_NOT_SET')

  const outcome = await buildNoteManifest(req)
  const written: string[] = []
  const errors = [...outcome.errors]

  if (!outcome.manifest) {
    // Plan §2 失败兜底 / §4.4: keep the AI's raw prose when it failed the JSON
    // contract (usually the near-miss note); fall back to the merged transcript
    // only when the model returned nothing usable.
    const merged = mergeConversations(
      [...new Set(req.conversationIds || [])].filter((id) => !!getConversation(id))
    )
    const fallbackName = `${sanitizeSlug(merged[0]?.title ?? 'note')}_raw.md`
    const target = join(folder, fallbackName)
    try {
      mkdirSync(folder, { recursive: true })
      writeFileSync(target, outcome.raw || mergedPromptText(merged), 'utf-8')
      written.push(target)
      errors.push('AI_JSON_PARSE_FALLBACK')
      L.warn('notes', 'generate: fallback raw write', { target })
    } catch (err: any) {
      throw new Error(`WRITE_FAILED: ${err.message}`)
    }
    return { written, format: 'single', errors }
  }

  // Unset ⇒ default true (plan §3), matching notes:config-get's NOTE_DEFAULTS.
  const subdirByTopic = (getSetting('note_subdir_by_topic') ?? 'true') === 'true'
  const topicSlug = sanitizeSlug(outcome.manifest.topic_slug || outcome.manifest.title)
  const baseDir = subdirByTopic ? join(folder, topicSlug) : folder

  try {
    mkdirSync(baseDir, { recursive: true })
  } catch (err: any) {
    throw new Error(`WRITE_FAILED: ${err.message}`)
  }

  for (const file of outcome.manifest.files) {
    const target = join(baseDir, file.rel_path)
    try {
      mkdirSync(dirname(target), { recursive: true })
      writeFileSync(target, file.content, 'utf-8')
      written.push(target)
    } catch (err: any) {
      errors.push(`WRITE_FAILED: ${file.rel_path}: ${err.message}`)
    }
  }

  L.info('notes', 'generate: done', {
    format: outcome.shape,
    written: written.length,
    errors: errors.length
  })
  return { written, format: outcome.shape, errors }
}
