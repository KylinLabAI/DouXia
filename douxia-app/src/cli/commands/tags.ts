/** `douxia tags [list|export]` — tag listing and export. */
import { mkdirSync, writeFileSync } from 'fs'
import { dirname, resolve } from 'path'
import type { ParsedArgs } from '../args'
import { flagString } from '../args'
import type { CliIo } from '../output'
import { CliError, emitResult } from '../output'

function csvEscape(v: unknown): string {
  const s = v === null || v === undefined ? '' : String(v)
  return /[",\n]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s
}

export async function run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number> {
  const database = await import('../../main/database')
  const action = args.action || 'list'
  const tags = database.listTags()

  if (action === 'list') {
    emitResult(io, json, 'tags.list', { items: tags, total: tags.length }, () => {
      if (tags.length === 0) return '(no tags)'
      const header = 'ID\tNAME\tCOLOR\tCONVERSATIONS'
      const lines = tags.map((t) => [t.id, t.name, t.color, t.conversation_count ?? 0].join('\t'))
      return [header, ...lines].join('\n')
    })
    return 0
  }

  if (action === 'export') {
    const format = (flagString(args, 'format') || 'json').toLowerCase()
    if (format !== 'json' && format !== 'csv') throw new CliError('USAGE', `--format must be json or csv, got "${format}"`)
    const outPath = resolve(flagString(args, 'out') || `tags-export.${format}`)
    mkdirSync(dirname(outPath), { recursive: true })

    const body =
      format === 'json'
        ? JSON.stringify(tags, null, 2)
        : ['id,name,color,created_at,conversation_count', ...tags.map((t) => [t.id, t.name, t.color, t.created_at, t.conversation_count ?? 0].map(csvEscape).join(','))].join('\n')
    writeFileSync(outPath, body, 'utf8')

    emitResult(io, json, 'tags.export', { path: outPath, format, total: tags.length }, () => `wrote ${outPath} (${tags.length} tag(s))`)
    return 0
  }

  throw new CliError('USAGE', `unknown tags action "${action}" (expected list | export)`)
}
