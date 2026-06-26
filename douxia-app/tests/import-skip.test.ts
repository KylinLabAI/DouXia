import { describe, it, expect } from 'vitest'

/**
 * Tests for the import skip/break optimization logic.
 *
 * Core invariant: sidebarItems sorted by updated_at descending ensures
 * that once we hit a conversation whose timestamp matches the local DB,
 * ALL subsequent (older) conversations are also unchanged → safe to break.
 *
 * These tests verify the sorting + skip decision logic extracted from
 * the capture:import-all handler in ipc.ts.
 */

interface SidebarItem {
  id: string
  title: string
  updated_at?: string
  created_at?: string
}

interface LocalConv {
  id: string
  doubao_id: string
  title: string
  message_count: number
  updated_at: string
}

/**
 * Replicate the sort logic from ipc.ts:
 * Sort by updated_at descending, items without timestamps go to end.
 */
function sortSidebarItems(items: SidebarItem[]): SidebarItem[] {
  return [...items].sort((a, b) => {
    if (!a.updated_at && !b.updated_at) return 0
    if (!a.updated_at) return 1
    if (!b.updated_at) return -1
    return b.updated_at.localeCompare(a.updated_at)
  })
}

/**
 * Replicate the skip/import decision logic from ipc.ts.
 * Returns which items would be imported, skipped, or break-skipped.
 */
function simulateImportDecisions(
  sidebarItems: SidebarItem[],
  localDb: Map<string, LocalConv>
): { imported: string[]; skipped: string[]; breakSkipped: string[] } {
  const sorted = sortSidebarItems(sidebarItems)
  const imported: string[] = []
  const skipped: string[] = []
  const breakSkipped: string[] = []

  for (let i = 0; i < sorted.length; i++) {
    const item = sorted[i]
    const existing = localDb.get(item.id)

    if (existing && existing.message_count > 0) {
      // Timestamp match → break (skip all remaining)
      if (item.updated_at && existing.updated_at === item.updated_at) {
        for (let j = i; j < sorted.length; j++) {
          breakSkipped.push(sorted[j].title)
        }
        break
      }
      // Timestamp differs → rescrape
      if (item.updated_at) {
        imported.push(item.title)
        continue
      }
      // No timestamp → skip
      skipped.push(item.title)
      continue
    }

    // New or empty → import
    imported.push(item.title)
  }

  return { imported, skipped, breakSkipped }
}

// ─── Tests ───────────────────────────────────────────────────────────

describe('sidebarItems sort order', () => {
  it('sorts by updated_at descending (newest first)', () => {
    const items: SidebarItem[] = [
      { id: '3', title: 'Old', updated_at: '2026-06-10 10:00:00' },
      { id: '1', title: 'Newest', updated_at: '2026-06-15 10:00:00' },
      { id: '2', title: 'Middle', updated_at: '2026-06-12 10:00:00' },
    ]
    const sorted = sortSidebarItems(items)
    expect(sorted.map(i => i.title)).toEqual(['Newest', 'Middle', 'Old'])
  })

  it('puts items without updated_at at the end', () => {
    const items: SidebarItem[] = [
      { id: '1', title: 'NoTimestamp' },
      { id: '2', title: 'HasTimestamp', updated_at: '2026-06-15 10:00:00' },
      { id: '3', title: 'AlsoNoTimestamp' },
    ]
    const sorted = sortSidebarItems(items)
    expect(sorted[0].title).toBe('HasTimestamp')
    // The two without timestamps stay in relative order at the end
    expect(sorted.slice(1).map(i => i.title)).toEqual(['NoTimestamp', 'AlsoNoTimestamp'])
  })

  it('handles all items without timestamps', () => {
    const items: SidebarItem[] = [
      { id: '1', title: 'A' },
      { id: '2', title: 'B' },
    ]
    const sorted = sortSidebarItems(items)
    expect(sorted.length).toBe(2)
  })
})

describe('import skip/break optimization', () => {
  it('imports new conversations (not in DB)', () => {
    const items: SidebarItem[] = [
      { id: '1', title: 'New1', updated_at: '2026-06-15 10:00:00' },
      { id: '2', title: 'New2', updated_at: '2026-06-14 10:00:00' },
    ]
    const db = new Map<string, LocalConv>()

    const result = simulateImportDecisions(items, db)
    expect(result.imported).toEqual(['New1', 'New2'])
    expect(result.breakSkipped).toEqual([])
  })

  it('2 new + 100 old → imports 2, breaks at first old match', () => {
    const items: SidebarItem[] = [
      { id: 'new1', title: 'NewConv1', updated_at: '2026-06-15 12:00:00' },
      { id: 'new2', title: 'NewConv2', updated_at: '2026-06-15 11:00:00' },
    ]
    // Add 100 old conversations that match local DB
    const db = new Map<string, LocalConv>()
    for (let i = 0; i < 100; i++) {
      const ts = `2026-06-${String(10).padStart(2, '0')} ${String(i % 24).padStart(2, '0')}:00:00`
      const id = `old${i}`
      items.push({ id, title: `OldConv${i}`, updated_at: ts })
      db.set(id, { id: `uuid-${i}`, doubao_id: id, title: `OldConv${i}`, message_count: 10, updated_at: ts })
    }

    const result = simulateImportDecisions(items, db)
    expect(result.imported).toEqual(['NewConv1', 'NewConv2'])
    // First old match triggers break, skipping all 100 old conversations
    expect(result.breakSkipped.length).toBe(100)
    expect(result.breakSkipped[0]).toBe('OldConv23') // 2026-06-10 23:00:00 is newest old
  })

  it('rescrapes conversations whose updated_at changed', () => {
    const items: SidebarItem[] = [
      { id: '1', title: 'Updated', updated_at: '2026-06-15 12:00:00' },
      { id: '2', title: 'Same', updated_at: '2026-06-14 10:00:00' },
      { id: '3', title: 'AlsoSame', updated_at: '2026-06-13 10:00:00' },
    ]
    const db = new Map<string, LocalConv>([
      ['1', { id: 'u1', doubao_id: '1', title: 'Updated', message_count: 5, updated_at: '2026-06-14 08:00:00' }],
      ['2', { id: 'u2', doubao_id: '2', title: 'Same', message_count: 10, updated_at: '2026-06-14 10:00:00' }],
      ['3', { id: 'u3', doubao_id: '3', title: 'AlsoSame', message_count: 8, updated_at: '2026-06-13 10:00:00' }],
    ])

    const result = simulateImportDecisions(items, db)
    expect(result.imported).toEqual(['Updated'])
    // 'Same' matches → break, skips 'Same' and 'AlsoSame'
    expect(result.breakSkipped).toEqual(['Same', 'AlsoSame'])
  })

  it('old conversation with new messages sorted before unchanged ones', () => {
    // This was the original bug: WebRTC had new messages but was sorted
    // after an unchanged conversation and got skipped by break.
    // With sorting by updated_at desc, this no longer happens.
    const items: SidebarItem[] = [
      { id: 'webrtc', title: 'WebRTC介绍', updated_at: '2026-06-15 09:00:00' },
      { id: 'dev', title: '个人开发者出海', updated_at: '2026-06-15 08:00:00' },
      { id: 'old1', title: 'OldConv', updated_at: '2026-06-10 10:00:00' },
    ]
    const db = new Map<string, LocalConv>([
      // WebRTC has stale timestamp (was updated on doubao but not re-imported)
      ['webrtc', { id: 'u1', doubao_id: 'webrtc', title: 'WebRTC介绍', message_count: 28, updated_at: '2026-06-14 10:00:00' }],
      // dev also has new messages
      ['dev', { id: 'u2', doubao_id: 'dev', title: '个人开发者出海', message_count: 27, updated_at: '2026-06-14 08:00:00' }],
      // old1 is unchanged
      ['old1', { id: 'u3', doubao_id: 'old1', title: 'OldConv', message_count: 10, updated_at: '2026-06-10 10:00:00' }],
    ])

    const result = simulateImportDecisions(items, db)
    // Both updated conversations get re-imported
    expect(result.imported).toEqual(['WebRTC介绍', '个人开发者出海'])
    // OldConv matches → break
    expect(result.breakSkipped).toEqual(['OldConv'])
  })

  it('skips conversations without updated_at (no timestamp)', () => {
    const items: SidebarItem[] = [
      { id: '1', title: 'HasTs', updated_at: '2026-06-15 10:00:00' },
      { id: '2', title: 'NoTs' },
    ]
    const db = new Map<string, LocalConv>([
      ['1', { id: 'u1', doubao_id: '1', title: 'HasTs', message_count: 5, updated_at: '2026-06-15 10:00:00' }],
      ['2', { id: 'u2', doubao_id: '2', title: 'NoTs', message_count: 3, updated_at: '2026-06-10 10:00:00' }],
    ])

    const result = simulateImportDecisions(items, db)
    // HasTs matches → break, but NoTs has no updated_at so it's after HasTs in sort
    // HasTs triggers break which skips everything after it including NoTs
    expect(result.breakSkipped).toEqual(['HasTs', 'NoTs'])
    expect(result.imported).toEqual([])
  })

  it('imports conversations with message_count=0 even if timestamps match', () => {
    const items: SidebarItem[] = [
      { id: '1', title: 'EmptyConv', updated_at: '2026-06-15 10:00:00' },
    ]
    const db = new Map<string, LocalConv>([
      ['1', { id: 'u1', doubao_id: '1', title: 'EmptyConv', message_count: 0, updated_at: '2026-06-15 10:00:00' }],
    ])

    const result = simulateImportDecisions(items, db)
    expect(result.imported).toEqual(['EmptyConv'])
    expect(result.breakSkipped).toEqual([])
  })

  it('handles mixed: new + updated + unchanged + no-timestamp', () => {
    const items: SidebarItem[] = [
      { id: 'new', title: 'Brand New', updated_at: '2026-06-15 15:00:00' },
      { id: 'updated', title: 'Got New Msgs', updated_at: '2026-06-15 14:00:00' },
      { id: 'unchanged', title: 'Same Same', updated_at: '2026-06-15 13:00:00' },
      { id: 'nots', title: 'No Timestamp' },
    ]
    const db = new Map<string, LocalConv>([
      ['updated', { id: 'u2', doubao_id: 'updated', title: 'Got New Msgs', message_count: 5, updated_at: '2026-06-14 10:00:00' }],
      ['unchanged', { id: 'u3', doubao_id: 'unchanged', title: 'Same Same', message_count: 10, updated_at: '2026-06-15 13:00:00' }],
      ['nots', { id: 'u4', doubao_id: 'nots', title: 'No Timestamp', message_count: 3, updated_at: '2026-06-10 10:00:00' }],
    ])

    const result = simulateImportDecisions(items, db)
    // Brand New (not in DB) → import
    // Got New Msgs (timestamp changed) → import
    // Same Same (timestamp match) → break, also skips No Timestamp
    expect(result.imported).toEqual(['Brand New', 'Got New Msgs'])
    expect(result.breakSkipped).toEqual(['Same Same', 'No Timestamp'])
    expect(result.skipped).toEqual([])
  })
})
