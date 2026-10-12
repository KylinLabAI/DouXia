import { createHash } from 'crypto'
import { getConversation, selectAllGeneratedNotes, type GeneratedNote } from '../database'
import { mergeConversationList, mergedPromptText } from './merge'

export type OutdatedNote = Pick<
  GeneratedNote,
  'id' | 'content_hash' | 'source_conversation_ids' | 'created_at'
>

export type OutdatedGeneratedNote = GeneratedNote & { outdated: boolean }

// TODO-006 §5: `updated_at` / `created_at` are not always `YYYY-MM-DD HH:MM:SS`
// — a vendor's raw epoch string reaches the row untouched, and its lexicographic
// order says nothing about time. Parse both sides; anything unparsable means
// "cannot prove it predates the note", so the cheap pre-filter is skipped and the
// hash decides (fail-open towards「需更新」, never towards a missed update).
function parseTimestamp(value?: string | null): number | null {
  if (!value) return null
  const ms = Date.parse(value)
  return Number.isNaN(ms) ? null : ms
}

// Plan §12.5: a note is `outdated` when its source conversations changed since
// generation. Cheap pre-filter first — a conversation last touched strictly
// before the note was created cannot have changed the merged snapshot — then
// recompute the merged-prompt hash the note stored at generation time
// (design §5 `content_hash`). Equal timestamps fall through to the hash, so a
// same-second capture is never silently missed.
export function isNoteOutdated(note: OutdatedNote): boolean {
  if (!note.content_hash) return false
  const conversations = note.source_conversation_ids
    .map((id) => getConversation(id))
    .filter((c): c is NonNullable<typeof c> => c !== null)
  if (conversations.length === 0) return false
  const noteTime = parseTimestamp(note.created_at)
  const untouched =
    noteTime !== null &&
    conversations.every((c) => {
      const updated = parseTimestamp(c.updated_at)
      return updated !== null && updated < noteTime
    })
  if (untouched) return false
  const current = createHash('sha256')
    .update(mergedPromptText(mergeConversationList(conversations)))
    .digest('hex')
    .slice(0, 16)
  return current !== note.content_hash
}

/** Plan §12.5: conversation-row yellow「需更新」— only conversations that HAVE an
 * outdated note appear (same omission semantics as the count map). */
export function getNoteOutdatedMap(conversationIds: string[]): Record<string, boolean> {
  const map: Record<string, boolean> = {}
  if (conversationIds.length === 0) return map
  const wanted = new Set(conversationIds)
  for (const note of selectAllGeneratedNotes()) {
    if (!isNoteOutdated(note)) continue
    for (const id of note.source_conversation_ids) {
      if (wanted.has(id)) map[id] = true
    }
  }
  return map
}

/** Note-level `outdated` flag for list rows (notes:list / notes:list-by-conversation). */
export function withOutdated(notes: GeneratedNote[]): OutdatedGeneratedNote[] {
  return notes.map((note) => ({ ...note, outdated: isNoteOutdated(note) }))
}

/** §12.6 list-by-conversation: every note whose sources include this conversation. */
export function listNotesForConversation(conversationId: string): OutdatedGeneratedNote[] {
  const rows = selectAllGeneratedNotes().filter((n) =>
    n.source_conversation_ids.includes(conversationId)
  )
  return withOutdated(rows)
}
