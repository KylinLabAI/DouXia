/**
 * TODO-037 — group-capture result contract.
 *
 * Shared by the Doubao scrape (preload), the importer (main), the preload
 * bridge and the conversation-list warning. Kept Electron-free and pure so all
 * five reason values and the fail-closed mapping rule are unit-testable.
 */
export type GroupCaptureStatus = 'ok' | 'unavailable'

export type GroupCaptureReason =
  | 'VIEW_NOT_READY'
  | 'NO_PROJECT_SECTION'
  | 'NO_CHAT_LINKS'
  | 'TIMEOUT'
  | 'CANCELLED'

export interface GroupCaptureGroup {
  name: string
  ids: string[]
}

export interface GroupCaptureResult {
  groups: GroupCaptureGroup[]
  status: GroupCaptureStatus
  /** null for a successful capture; one of the five reasons otherwise. */
  reason: GroupCaptureReason | null
}

export interface GroupCaptureSummary {
  status: GroupCaptureStatus
  reason: GroupCaptureReason | null
  folders: number
  ids: number
}

export function unavailableGroupCapture(reason: GroupCaptureReason): GroupCaptureResult {
  return { groups: [], status: 'unavailable', reason }
}

/**
 * TODO-036 → TODO-037 bridge: only a `ready` vendor page can have a readable
 *「项目」sidebar. Kept here so the gate is behaviourally testable without Electron.
 */
export function groupCaptureGateReason(state: string): GroupCaptureReason | null {
  return state === 'ready' ? null : 'VIEW_NOT_READY'
}

export function buildGroupCaptureSummary(result: GroupCaptureResult): GroupCaptureSummary {
  const ids = new Set<string>()
  for (const group of result.groups) {
    for (const id of group.ids) ids.add(id)
  }
  return {
    status: result.status,
    reason: result.reason,
    folders: result.groups.length,
    ids: ids.size,
  }
}

/**
 * First-wins id → folder mapping from a successful capture. Any unavailable
 * capture plans nothing: the importer then writes no `group_name` and never
 * clears a group value already stored on a conversation.
 */
export function planGroupMapping(result: GroupCaptureResult): Map<string, string> {
  const mapping = new Map<string, string>()
  if (result.status !== 'ok') return mapping
  for (const group of result.groups) {
    for (const id of group.ids) {
      if (id && !mapping.has(id)) mapping.set(id, group.name)
    }
  }
  return mapping
}
