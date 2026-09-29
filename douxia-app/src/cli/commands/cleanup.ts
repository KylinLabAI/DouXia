/** `douxia cleanup` — report (default) / expire / purge deleted conversations. */
import type { ParsedArgs } from '../args'
import { flagBool, flagInt } from '../args'
import type { CliIo } from '../output'
import { CliError, emitResult } from '../output'

export async function run(args: ParsedArgs, io: CliIo, json: boolean): Promise<number> {
  const database = await import('../../main/database')

  const expireDays = flagInt(args, 'expire')
  const purgeDeleted = flagBool(args, 'purge-deleted')
  const dryRun = flagBool(args, 'dry-run')
  if (expireDays !== undefined && expireDays < 0) throw new CliError('USAGE', '--expire expects days >= 0')
  if (purgeDeleted && expireDays !== undefined) {
    throw new CliError('USAGE', '--purge-deleted and --expire are mutually exclusive')
  }

  const stats = database.getDbStats()
  const db = database.getDb()

  const deleted = (db.prepare(`SELECT COUNT(*) AS c FROM conversations WHERE status = 'deleted'`).get() as { c: number }).c
  const days = expireDays ?? 30
  const expirable = (
    db
      .prepare(
        `SELECT COUNT(*) AS c FROM conversations
         WHERE status = 'deleted' AND deleted_at IS NOT NULL
           AND datetime(deleted_at, ?) < datetime('now','localtime')`
      )
      .get(`+${days} days`) as { c: number }
  ).c

  const wantsAction = purgeDeleted || expireDays !== undefined
  let expired = 0
  let purged = 0
  if (wantsAction && !dryRun) {
    if (purgeDeleted) {
      purged = database.purgeAllDeletedConversations()
    } else if (expireDays !== undefined) {
      expired = db
        .prepare(
          `DELETE FROM conversations
           WHERE status = 'deleted' AND deleted_at IS NOT NULL
             AND datetime(deleted_at, ?) < datetime('now','localtime')`
        )
        .run(`+${expireDays} days`).changes
    }
  }

  const action = purgeDeleted ? 'purge-deleted' : expireDays !== undefined ? 'expire' : 'report'
  const data = {
    report: {
      conversationCount: stats.conversationCount,
      messageCount: stats.messageCount,
      dbSizeBytes: stats.size,
      deleted,
      expirable,
      expireDays: days
    },
    action,
    dryRun,
    expired,
    purged
  }

  const summary = !wantsAction
    ? 'report only — pass --expire <days> / --purge-deleted to modify, --dry-run to preview'
    : dryRun
      ? `dry-run: would ${purgeDeleted ? `purge ${deleted} soft-deleted row(s)` : `expire ${expirable} row(s) (deleted > ${expireDays}d)`}`
      : `done: purged=${purged} expired=${expired}`

  emitResult(io, json, 'cleanup', data, () =>
    [
      `conversations: ${stats.conversationCount} · messages: ${stats.messageCount} · db: ${stats.size} bytes`,
      `soft-deleted: ${deleted} · deleted > ${days}d: ${expirable}`,
      summary
    ].join('\n')
  )
  return 0
}
