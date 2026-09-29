/** `douxia cards [list|export]` — knowledge card listing and Markdown export. */
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import type { ParsedArgs } from '../args'
import { flagInt, flagString } from '../args'
import { sanitizeFilename } from '../../shared/conversation-export'
import type { CliIo } from '../output'
import { CliError, emitResult } from '../output'

export async function run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number> {
  const database = await import('../../main/database')
  const action = args.action || 'list'

  if (action === 'list') {
    const page = flagInt(args, 'page', 1) ?? 1
    const pageSize = flagInt(args, 'page-size', 20) ?? 20
    if (page < 1 || pageSize < 1) throw new CliError('USAGE', '--page and --page-size must be >= 1')
    const result = database.listKnowledgeCards({ page, pageSize })
    emitResult(io, json, 'cards.list', { items: result.items, total: result.total, page, pageSize }, () => {
      if (result.items.length === 0) return '(no knowledge cards)'
      const lines = result.items.map((c) => `${c.id}\t${c.created_at}\t${c.title.replace(/\s+/g, ' ')}`)
      lines.push(`total ${result.total}`)
      return ['ID\tCREATED\tTITLE', ...lines].join('\n')
    })
    return 0
  }

  if (action === 'export') {
    const outDir = resolve(flagString(args, 'out') || join(process.cwd(), 'cards-export'))
    mkdirSync(outDir, { recursive: true })

    const pageSize = 100
    let pageNo = 1
    const files: { id: number; path: string }[] = []
    for (;;) {
      const result = database.listKnowledgeCards({ page: pageNo, pageSize })
      for (const card of result.items) {
        const base = sanitizeFilename(card.title || `card-${card.id}`) || `card-${card.id}`
        let filePath = join(outDir, `${base}.md`)
        let n = 2
        while (existsSync(filePath)) {
          filePath = join(outDir, `${base}-${n}.md`)
          n++
        }
        writeFileSync(filePath, card.content || '', 'utf8')
        files.push({ id: card.id, path: filePath })
      }
      if (pageNo * pageSize >= result.total) break
      pageNo++
    }

    emitResult(io, json, 'cards.export', { files, total: files.length }, () => `wrote ${files.length} card file(s) to ${outDir}`)
    return 0
  }

  throw new CliError('USAGE', `unknown cards action "${action}" (expected list | export)`)
}
