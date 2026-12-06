/**
 * TODO-037 — group-capture result contract.
 *
 * Shared by the Doubao scrape (preload), the importer (main), the preload
 * bridge and the conversation-list warning. Kept Electron-free and pure so all
 * reason values and the fail-closed mapping rule are unit-testable.
 *
 * TODO-038 — coverage-aware summaries: the scrape itself still reports only
 * `ok`/`unavailable` (it cannot know the API-side conversation set), but the
 * importer compares the captured IDs against the group-eligible API ID set and
 * the summary gains `expected`/`captured`/`missing` counts plus an explicit
 * `partial` status with reason `PARTIAL_COVERAGE`, so a 32-of-135 capture is no
 * longer indistinguishable from a complete one.
 */
export type GroupCaptureStatus = 'ok' | 'partial' | 'unavailable'

export type GroupCaptureReason =
  | 'VIEW_NOT_READY'
  | 'NO_PROJECT_SECTION'
  | 'DOM_NOT_READY'
  | 'NO_CHAT_LINKS'
  | 'TIMEOUT'
  | 'CANCELLED'
  | 'PARTIAL_COVERAGE'

export interface GroupCaptureGroup {
  name: string
  ids: string[]
}

export interface GroupCaptureResult {
  groups: GroupCaptureGroup[]
  status: GroupCaptureStatus
  /** null for a successful capture; one of the defined reasons otherwise. */
  reason: GroupCaptureReason | null
}

export interface GroupCaptureSummary {
  status: GroupCaptureStatus
  reason: GroupCaptureReason | null
  folders: number
  ids: number
  /** Group-eligible API conversation count compared with the capture (0 when unknown). */
  expected: number
  /** Eligible IDs the capture actually mapped to a folder (0 when unknown). */
  captured: number
  /** expected − captured (0 when unknown). */
  missing: number
}

/** Bounded diagnostic sample size for missing conversation IDs (TODO-038). */
export const MISSING_ID_SAMPLE_LIMIT = 20

export interface GroupCoverage {
  expected: number
  captured: number
  missing: number
  /** First {@link MISSING_ID_SAMPLE_LIMIT} missing IDs, for the diagnostic log. */
  missingSample: string[]
}

/**
 * TODO-038 / TODO-040 — compare the group-eligible API conversation ID set
 * against the IDs the group capture actually mapped. Both inputs are
 * deduplicated first-wins so repeated API rows or double-captured IDs cannot
 * inflate the counts. A captured ID outside the eligible set is ignored here:
 * coverage answers "how many grouped conversations did we read?", not "how
 * many links did the DOM contain?".
 */
export function evaluateGroupCoverage(
  expectedIds: Iterable<string>,
  capturedIds: Iterable<string>
): GroupCoverage {
  const capturedSet = new Set<string>()
  for (const id of capturedIds) {
    if (id) capturedSet.add(id)
  }
  const seen = new Set<string>()
  const missing: string[] = []
  let captured = 0
  for (const id of expectedIds) {
    if (!id || seen.has(id)) continue
    seen.add(id)
    if (capturedSet.has(id)) captured++
    else missing.push(id)
  }
  return {
    expected: seen.size,
    captured,
    missing: missing.length,
    missingSample: missing.slice(0, MISSING_ID_SAMPLE_LIMIT),
  }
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

export function buildGroupCaptureSummary(
  result: GroupCaptureResult,
  coverage?: GroupCoverage
): GroupCaptureSummary {
  const ids = new Set<string>()
  for (const group of result.groups) {
    for (const id of group.ids) ids.add(id)
  }
  // Coverage is only meaningful for a capture that actually mapped groups:
  // an unavailable capture keeps zero counts (the reason text already explains
  // why nothing was read), and without an API list there is nothing to compare.
  const usable = result.status === 'ok' && coverage
  const status: GroupCaptureStatus =
    usable && coverage!.missing > 0 ? 'partial' : result.status
  const reason: GroupCaptureReason | null =
    usable && coverage!.missing > 0 ? 'PARTIAL_COVERAGE' : result.reason
  return {
    status,
    reason,
    folders: result.groups.length,
    ids: ids.size,
    expected: usable ? coverage!.expected : 0,
    captured: usable ? coverage!.captured : 0,
    missing: usable ? coverage!.missing : 0,
  }
}

/**
 * TODO-038 — pure warning mapping for the conversation list. One source of
 * truth for which summary produces which warning; keeps the Vue component a
 * thin renderer. `none` = full capture (or nothing imported), so no warning.
 */
export function groupCaptureWarning(summary: GroupCaptureSummary | null | undefined): {
  kind: 'none' | 'partial' | 'unavailable'
  reason: GroupCaptureReason | null
} {
  if (!summary) return { kind: 'none', reason: null }
  if (summary.status === 'partial') return { kind: 'partial', reason: 'PARTIAL_COVERAGE' }
  if (summary.status === 'unavailable') return { kind: 'unavailable', reason: summary.reason }
  return { kind: 'none', reason: null }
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
