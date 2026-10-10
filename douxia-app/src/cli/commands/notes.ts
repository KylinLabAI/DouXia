/**
 * `douxia notes [generate|list|config]` — knowledge notes, headless.
 *
 * generate/list/config share the app's database and the same generation code
 * path as the GUI (`notes:generate`), including the `generated_notes` record
 * and the optional Git sync (plan §8).
 */
import type { ParsedArgs } from '../args'
import { flagInt, flagString } from '../args'
import type { CliIo } from '../output'
import { CliError, emitResult } from '../output'
import { homedir } from 'os'
import { join } from 'path'

const NOTE_SETTING_KEYS = [
  'note_local_folder',
  'note_repo_url',
  'note_default_format',
  'note_git_auto_push',
  'note_subdir_by_topic'
] as const

const BOOLEAN_NOTE_KEYS = ['note_git_auto_push', 'note_subdir_by_topic']

function mapGenerateError(err: any): CliError {
  const msg = err?.message || String(err)
  if (msg.startsWith('NOTE_FOLDER_NOT_SET')) {
    return new CliError(
      'USAGE',
      'note folder not set — pass --out <dir> or run: douxia notes config --set note_local_folder=<dir>'
    )
  }
  if (msg.startsWith('FORMAT_UNSUPPORTED')) {
    return new CliError('USAGE', 'unknown output format (expected auto|brief|single|folder)')
  }
  if (msg.startsWith('CONVERSATION_NOT_FOUND')) {
    return new CliError('IO', 'conversation not found or deleted')
  }
  if (msg === 'AI_NOT_CONFIGURED') {
    return new CliError('IO', 'AI not configured — set it in the GUI under Settings → AI engine')
  }
  if (msg.startsWith('WRITE_FAILED')) return new CliError('IO', msg)
  return new CliError('INTERNAL', msg)
}

export async function run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number> {
  const database = await import('../../main/database')
  const action = args.action || 'list'

  if (action === 'list') {
    const page = flagInt(args, 'page', 1) ?? 1
    const pageSize = flagInt(args, 'page-size', 20) ?? 20
    if (page < 1 || pageSize < 1) throw new CliError('USAGE', '--page and --page-size must be >= 1')
    const result = database.listGeneratedNotes({ page, pageSize })
    emitResult(io, json, 'notes.list', { items: result.items, total: result.total, page, pageSize }, () => {
      if (result.items.length === 0) return '(no generated notes)'
      const lines = result.items.map((n) => {
        const files = n.rel_paths.length
        const sources = n.source_conversation_ids.length
        return `${n.id}\t${n.created_at}\t${n.format}\t${files} file(s)\t${sources} conv(s)\t${n.title.replace(/\s+/g, ' ')}`
      })
      lines.push(`total ${result.total}`)
      return ['ID\tCREATED\tFORMAT\tFILES\tSOURCES\tTITLE', ...lines].join('\n')
    })
    return 0
  }

  if (action === 'config') {
    const set = flagString(args, 'set')
    if (set !== undefined) {
      const eq = set.indexOf('=')
      if (eq <= 0) throw new CliError('USAGE', '--set expects <key>=<value>')
      const key = set.slice(0, eq)
      let value = set.slice(eq + 1)
      if (!(NOTE_SETTING_KEYS as readonly string[]).includes(key)) {
        throw new CliError('USAGE', `unknown setting "${key}" (known: ${NOTE_SETTING_KEYS.join(', ')})`)
      }
      if (key === 'note_default_format' && !['auto', 'brief', 'single', 'folder'].includes(value)) {
        throw new CliError('USAGE', `unknown format "${value}" (expected auto|brief|single|folder)`)
      }
      if (BOOLEAN_NOTE_KEYS.includes(key) && value !== 'true' && value !== 'false') {
        throw new CliError('USAGE', `${key} expects true|false (got "${value}")`)
      }
      // Design §8 example `--set note_local_folder=~/notes`: the shell does not
      // expand a tilde inside a word, so do it here.
      if (key === 'note_local_folder' && (value === '~' || value.startsWith('~/'))) {
        value = join(homedir(), value.slice(1))
      }
      database.setSetting(key, value)
      emitResult(io, json, 'notes.config', { [key]: value }, () => `${key}=${value}`)
      return 0
    }

    const settings: Record<string, string | null> = {}
    for (const key of NOTE_SETTING_KEYS) settings[key] = database.getSetting(key)
    emitResult(io, json, 'notes.config', { settings }, () =>
      NOTE_SETTING_KEYS.map((key) => `${key}=${settings[key] ?? ''}`).join('\n')
    )
    return 0
  }

  if (action === 'generate') {
    const idsRaw = flagString(args, 'ids')
    const ids = (idsRaw || '')
      .split(',')
      .map((s) => s.trim())
      .filter(Boolean)
    if (ids.length === 0) throw new CliError('USAGE', '--ids <id[,id...]> is required')

    const format = flagString(args, 'format') || 'auto'
    if (!['auto', 'brief', 'single', 'folder'].includes(format)) {
      throw new CliError('USAGE', `unknown format "${format}" (expected auto|brief|single|folder)`)
    }
    const out = flagString(args, 'out')

    const { generateNote } = await import('../../main/notes/generate')
    let result
    try {
      result = await generateNote({
        conversationIds: ids,
        format: format as 'auto' | 'brief' | 'single' | 'folder',
        overrideFolder: out
      })
    } catch (err: any) {
      throw mapGenerateError(err)
    }

    const data = {
      written: result.written,
      format: result.format,
      errors: result.errors,
      noteId: result.noteId ?? null,
      git: result.git ?? null
    }
    // Partial failure (missing conversations, write/git errors, raw fallback)
    // still emits `data`, but automation must not read it as success.
    const failure =
      result.errors.length > 0
        ? { code: 'IO' as const, message: result.errors.join('; ') }
        : undefined
    emitResult(
      io,
      json,
      'notes.generate',
      data,
      () => {
        const lines: string[] = [`wrote ${result.written.length} file(s) (note_id=${result.noteId ?? 'n/a'})`]
        for (const file of result.written) lines.push(`  ${file}`)
        if (result.git) {
          if (result.git.skipped) lines.push(`git: skipped (${result.git.reason})`)
          else if (result.git.error) lines.push(`git: ${result.git.error}`)
          else if (result.git.pushed) lines.push(`git: pushed ${result.git.commit || ''}`.trim())
          else lines.push(`git: ${result.git.reason || 'not pushed'}`)
        }
        if (result.errors.length) lines.push(`errors: ${result.errors.join('; ')}`)
        return lines.join('\n')
      },
      failure
    )
    return failure ? 1 : 0
  }

  throw new CliError('USAGE', `unknown notes action "${action}" (expected generate | list | config)`)
}
