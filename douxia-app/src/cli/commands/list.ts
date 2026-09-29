/** `douxia list` — conversation listing with GUI-equivalent filters. */
import type { ParsedArgs } from '../args'
import { flagInt, flagString } from '../args'
import type { CliIo } from '../output'
import { CliError, emitResult } from '../output'
import { KNOWN_VENDORS, resolveVendorNames } from '../vendors'

interface ListRow {
  id: string
  vendor: string
  title: string
  message_count: number
  status: string
  group_name: string | null
  updated_at: string
}

export async function run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number> {
  const database = await import('../../main/database')

  const page = flagInt(args, 'page', 1) ?? 1
  const pageSize = flagInt(args, 'page-size', 20) ?? 20
  if (page < 1 || pageSize < 1) throw new CliError('USAGE', '--page and --page-size must be >= 1')

  const tagRaw = flagString(args, 'tag')
  const tagIds = tagRaw
    ? tagRaw.split(',').map((t) => Number.parseInt(t.trim(), 10)).filter((n) => Number.isFinite(n))
    : undefined
  if (tagRaw && (!tagIds || tagIds.length === 0)) throw new CliError('USAGE', `--tag expects numeric id(s), got "${tagRaw}"`)

  const vendorFlag = flagString(args, 'vendor')
  let vendorFilter: string | undefined
  if (vendorFlag && vendorFlag !== 'all') {
    const names = resolveVendorNames(vendorFlag, KNOWN_VENDORS)
    if (names.length !== 1) throw new CliError('USAGE', '--vendor expects a single vendor for list (use comma-free value)')
    vendorFilter = names[0]
  }
  const statusFlag = flagString(args, 'status')
  if (statusFlag && !['active', 'archived', 'deleted'].includes(statusFlag)) {
    throw new CliError('USAGE', `--status must be active|archived|deleted, got "${statusFlag}"`)
  }

  const result = database.listConversations({
    page,
    pageSize,
    status: statusFlag,
    vendor: vendorFilter,
    group: flagString(args, 'group'),
    tagIds,
    keyword: flagString(args, 'keyword'),
    dateFrom: flagString(args, 'from'),
    dateTo: flagString(args, 'to')
  })

  const rows: ListRow[] = result.items.map((c) => ({
    id: c.id,
    vendor: c.vendor,
    title: c.title,
    message_count: c.message_count,
    status: c.status,
    group_name: c.group_name,
    updated_at: c.updated_at
  }))

  const totalPages = Math.max(1, Math.ceil(result.total / pageSize))
  emitResult(
    io,
    json,
    'list',
    { items: rows, total: result.total, page, pageSize, totalPages },
    () => {
      if (rows.length === 0) return '(no conversations)'
      const header = 'ID\tVENDOR\tMSGS\tUPDATED\tGROUP\tTITLE'
      const lines = rows.map((r) =>
        [r.id, r.vendor, r.message_count, r.updated_at, r.group_name ?? '', r.title.replace(/\s+/g, ' ')].join('\t')
      )
      lines.push(`page ${page}/${totalPages} · total ${result.total}`)
      return [header, ...lines].join('\n')
    }
  )
  return 0
}
