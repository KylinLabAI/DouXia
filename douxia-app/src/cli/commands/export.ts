/** `douxia export` (alias: `aggregate`) — export conversations to Markdown/HTML files. */
import { existsSync, mkdirSync, writeFileSync } from 'fs'
import { join, resolve } from 'path'
import type { ParsedArgs } from '../args'
import { flagBool, flagString } from '../args'
import { sanitizeFilename, conversationToHtml, conversationToMarkdown } from '../../shared/conversation-export'
import type { CliIo } from '../output'
import { CliError, emitResult } from '../output'
import { KNOWN_VENDORS, resolveVendorNames } from '../vendors'

export async function run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number> {
  const command = args.command === 'aggregate' ? 'aggregate' : 'export'
  const idsRaw = flagString(args, 'ids')
  const vendorRaw = flagString(args, 'vendor')
  if (!idsRaw && !vendorRaw) {
    throw new CliError('USAGE', 'select conversations with --ids <id[,id...]> and/or --vendor <all|doubao|yuanbao|deepseek|gpt>')
  }

  const database = await import('../../main/database')
  const ids = new Set<string>()
  if (idsRaw) {
    for (const s of idsRaw.split(',')) {
      const t = s.trim()
      if (t) ids.add(t)
    }
  }
  if (vendorRaw) {
    for (const name of resolveVendorNames(vendorRaw, KNOWN_VENDORS)) {
      let page = 1
      for (;;) {
        const r = database.listConversations({ vendor: name, page, pageSize: 500 })
        for (const c of r.items) ids.add(c.id)
        if (page * 500 >= r.total) break
        page++
      }
    }
  }

  const format = (flagString(args, 'format') || 'md').toLowerCase()
  if (format !== 'md' && format !== 'html') throw new CliError('USAGE', `--format must be md or html, got "${format}"`)

  const toStdout = flagBool(args, 'stdout')
  if (toStdout && ids.size > 1) throw new CliError('USAGE', '--stdout exports exactly one conversation (--ids with a single id)')

  const outDir = resolve(flagString(args, 'out') || join(process.cwd(), 'douxia-export'))

  const files: { id: string; path: string }[] = []
  const missing: string[] = []
  let stdoutContent: string | undefined

  if (!toStdout) mkdirSync(outDir, { recursive: true })

  for (const id of ids) {
    const conv = database.getConversation(id)
    if (!conv) {
      missing.push(id)
      continue
    }
    const body = format === 'html' ? conversationToHtml(conv) : conversationToMarkdown(conv)
    if (toStdout) {
      // JSON mode embeds the document in the envelope; stdout stays one parseable JSON.
      if (json) stdoutContent = body
      else io.out(body)
      files.push({ id, path: '<stdout>' })
      continue
    }
    const base = sanitizeFilename(conv.title || conv.id.slice(0, 8)) || conv.id.slice(0, 8)
    let filePath = join(outDir, `${base}.${format}`)
    let n = 2
    while (existsSync(filePath)) {
      filePath = join(outDir, `${base}-${n}.${format}`)
      n++
    }
    writeFileSync(filePath, body, 'utf8')
    files.push({ id, path: filePath })
  }

  const failure =
    missing.length > 0 ? { code: 'IO' as const, message: `conversation(s) not found: ${missing.join(', ')}` } : undefined
  emitResult(
    io,
    json,
    command,
    { format, files: [...files], missing, ...(stdoutContent !== undefined ? { content: stdoutContent } : {}) },
    () => {
      // --stdout already printed the document on stdout; a summary line would
      // corrupt `douxia export ... --stdout > file`.
      if (toStdout) return ''
      const lines = files.map((f) => `wrote ${f.path}`)
      if (files.length === 0) lines.push('(no conversations matched)')
      if (missing.length > 0) lines.push(`not found: ${missing.join(', ')}`)
      return lines.join('\n')
    },
    failure
  )
  return missing.length > 0 ? 1 : 0
}
