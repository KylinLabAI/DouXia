/**
 * TODO-040 — process-local repair state for Doubao groups that the importer
 * could not read. No database schema change: the pending set lives only in the
 * main process and disappears on restart, matching the accepted limitation.
 */
import type { GroupCaptureReason } from '../shared/group-capture'

export const MAX_PENDING_GROUP_SYNC_ATTEMPTS = 3

/**
 * A detached Doubao view can keep a scrollable sidebar shell while rendering
 * zero chat links, so the scrape reports NO_CHAT_LINKS instead of
 * DOM_NOT_READY. Attaching is still the right repair for that hidden shape.
 */
export function shouldAttachDoubaoViewForRetry(
  reason: GroupCaptureReason | null,
  viewAttached: boolean
): boolean {
  return reason === 'DOM_NOT_READY' || (!viewAttached && reason === 'NO_CHAT_LINKS')
}

export interface PendingDoubaoGroupSync {
  conversationIds: string[]
  attempts: number
  reason: GroupCaptureReason | null
}

let pending: PendingDoubaoGroupSync | null = null

function copy(value: PendingDoubaoGroupSync): PendingDoubaoGroupSync {
  return { ...value, conversationIds: [...value.conversationIds] }
}

export function setPendingDoubaoGroupSync(
  conversationIds: Iterable<string>,
  reason: GroupCaptureReason | null
): PendingDoubaoGroupSync | null {
  const unique = Array.from(new Set(Array.from(conversationIds).filter((id) => !!id)))
  if (unique.length === 0) {
    pending = null
    return null
  }
  pending = { conversationIds: unique, attempts: 0, reason }
  return copy(pending)
}

export function getPendingDoubaoGroupSync(): PendingDoubaoGroupSync | null {
  return pending ? copy(pending) : null
}

export function clearPendingDoubaoGroupSync(): void {
  pending = null
}

/** Consume one retry slot. Returns null once the per-process cap is reached. */
export function takePendingGroupSyncAttempt(): PendingDoubaoGroupSync | null {
  if (!pending || pending.attempts >= MAX_PENDING_GROUP_SYNC_ATTEMPTS) {
    pending = null
    return null
  }
  pending = { ...pending, attempts: pending.attempts + 1 }
  return copy(pending)
}

/** Clear the pending repair once a later capture maps every eligible ID. */
export function clearPendingDoubaoGroupSyncIfCovered(capturedIds: Iterable<string>): boolean {
  if (!pending) return false
  const captured = new Set(Array.from(capturedIds).filter((id) => !!id))
  const covered = pending.conversationIds.every((id) => captured.has(id))
  if (covered) pending = null
  return covered
}
