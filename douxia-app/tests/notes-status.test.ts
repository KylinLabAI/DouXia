import { describe, it, expect, vi, beforeEach } from 'vitest'

// Plan §12.5 — outdated detection (notes/status.ts). merge.ts is pure, so only
// the database boundary is mocked; the merged-prompt hash runs for real.

const state = vi.hoisted(() => ({
  conversations: {} as Record<string, any>,
  notes: [] as any[]
}))

vi.mock('../src/main/database', () => ({
  getConversation: (id: string) => state.conversations[id] ?? null,
  selectAllGeneratedNotes: () => state.notes
}))

import {
  isNoteOutdated,
  getNoteOutdatedMap,
  listNotesForConversation,
  withOutdated
} from '../src/main/notes/status'
import { mergeConversationList, mergedPromptText } from '../src/main/notes/merge'
import { createHash } from 'crypto'

const hashOf = (convs: any[]) =>
  createHash('sha256').update(mergedPromptText(mergeConversationList(convs))).digest('hex').slice(0, 16)

function seedConversation(id: string, updated_at = '2026-01-01 10:00:00') {
  state.conversations[id] = {
    id,
    title: `对话 ${id}`,
    updated_at,
    messages: [
      { role: 'user', content: `问题 ${id}`, seq_order: 0 },
      { role: 'assistant', content: `回答 ${id}`, seq_order: 1 }
    ]
  }
  return state.conversations[id]
}

beforeEach(() => {
  state.conversations = {}
  state.notes = []
})

describe('isNoteOutdated', () => {
  it('is false without a content hash (legacy/unknown provenance)', () => {
    expect(isNoteOutdated({ id: 1, content_hash: null, source_conversation_ids: [], created_at: '2026-01-01 11:00:00' })).toBe(false)
    expect(isNoteOutdated({ id: 1, content_hash: '', source_conversation_ids: [], created_at: '2026-01-01 11:00:00' })).toBe(false)
  })

  it('is false when every source conversation was deleted', () => {
    expect(
      isNoteOutdated({ id: 1, content_hash: 'deadbeefdeadbeef', source_conversation_ids: ['gone'], created_at: '2026-01-01 11:00:00' })
    ).toBe(false)
  })

  it('is false when sources were untouched since generation (pre-filter)', () => {
    seedConversation('c1', '2026-01-01 10:00:00')
    // Wrong hash, but updated_at predates the note — the pre-filter must skip
    // the recompute entirely (this is the cheap-path guarantee).
    expect(
      isNoteOutdated({ id: 1, content_hash: 'deadbeefdeadbeef', source_conversation_ids: ['c1'], created_at: '2026-01-01 11:00:00' })
    ).toBe(false)
  })

  it('is false when content is unchanged (metadata-only update, no false positive)', () => {
    const conv = seedConversation('c1', '2026-01-01 12:00:00')
    const hash = hashOf([conv])
    expect(
      isNoteOutdated({ id: 1, content_hash: hash, source_conversation_ids: ['c1'], created_at: '2026-01-01 11:00:00' })
    ).toBe(false)
  })

  it('is true when source content changed after generation', () => {
    const conv = seedConversation('c1', '2026-01-01 12:00:00')
    conv.messages[1].content = '回答被更新了'
    expect(
      isNoteOutdated({ id: 1, content_hash: 'deadbeefdeadbeef', source_conversation_ids: ['c1'], created_at: '2026-01-01 11:00:00' })
    ).toBe(true)
  })

  // TODO-006 §5: `updated_at` is not always `YYYY-MM-DD HH:MM:SS`. A vendor's raw
  // epoch string sorts before any '2026-…' timestamp, so the old lexicographic
  // pre-filter reported「未变更」and MISSED a real update.
  it('does not let an unparsable conversation timestamp hide a real change', () => {
    seedConversation('c1', '1759286400')
    expect(
      isNoteOutdated({ id: 1, content_hash: 'deadbeefdeadbeef', source_conversation_ids: ['c1'], created_at: '2026-01-01 11:00:00' })
    ).toBe(true)
  })

  it('does not let an unparsable note timestamp hide a real change', () => {
    seedConversation('c1', '2026-01-01 12:00:00')
    expect(
      isNoteOutdated({ id: 1, content_hash: 'deadbeefdeadbeef', source_conversation_ids: ['c1'], created_at: 'not-a-timestamp' })
    ).toBe(true)
  })

  // gpt writes `toISOString()` — still parsed, still local-timezone agnostic when
  // both sides are ISO. The cheap path must keep working for it.
  it('still skips the hash when both sides parse and the source predates the note', () => {
    seedConversation('c1', '2026-01-01T09:00:00.000Z')
    expect(
      isNoteOutdated({ id: 1, content_hash: 'deadbeefdeadbeef', source_conversation_ids: ['c1'], created_at: '2026-01-01T11:00:00.000Z' })
    ).toBe(false)
  })

  it('is true for same-second updates (equal timestamps never skip the hash)', () => {
    seedConversation('c1', '2026-01-01 11:00:00')
    expect(
      isNoteOutdated({ id: 1, content_hash: 'deadbeefdeadbeef', source_conversation_ids: ['c1'], created_at: '2026-01-01 11:00:00' })
    ).toBe(true)
  })
})

describe('getNoteOutdatedMap / list helpers', () => {
  it('flags only requested conversations that have an outdated note', () => {
    seedConversation('fresh', '2026-01-01 10:00:00')
    seedConversation('stale', '2026-01-01 12:00:00')
    seedConversation('none', '2026-01-01 10:00:00')

    state.notes = [
      {
        id: 1,
        content_hash: hashOf([state.conversations.fresh]),
        source_conversation_ids: ['fresh'],
        created_at: '2026-01-01 11:00:00'
      },
      {
        id: 2,
        content_hash: 'deadbeefdeadbeef',
        source_conversation_ids: ['stale', 'unrequested'],
        created_at: '2026-01-01 11:00:00'
      }
    ]

    const map = getNoteOutdatedMap(['fresh', 'stale', 'none'])
    expect(map['stale']).toBe(true)
    expect('fresh' in map).toBe(false)
    expect('none' in map).toBe(false)
    expect('unrequested' in map).toBe(false)

    expect(getNoteOutdatedMap([])).toEqual({})
  })

  it('withOutdated flags rows and listNotesForConversation filters by source', () => {
    seedConversation('c1', '2026-01-01 12:00:00')
    seedConversation('c2', '2026-01-01 12:00:00')
    const base = {
      title: 'n',
      format: 'single',
      local_folder: '/tmp/n',
      rel_paths: ['n.md'],
      source_conversation_ids: ['c1'],
      created_at: '2026-01-01 11:00:00'
    }
    state.notes = [
      { id: 1, content_hash: 'deadbeefdeadbeef', ...base },
      {
        id: 2,
        ...base,
        content_hash: hashOf([state.conversations.c2]),
        source_conversation_ids: ['c2'],
        rel_paths: ['o.md']
      }
    ]

    const flagged = withOutdated(state.notes as any)
    expect(flagged[0].outdated).toBe(true)
    expect(flagged[1].outdated).toBe(false)

    const rows = listNotesForConversation('c1')
    expect(rows.length).toBe(1)
    expect(rows[0].id).toBe(1)
    expect(rows[0].outdated).toBe(true)

    const otherRows = listNotesForConversation('c2')
    expect(otherRows.length).toBe(1)
    expect(otherRows[0].id).toBe(2)
    expect(otherRows[0].outdated).toBe(false)

    expect(listNotesForConversation('missing')).toEqual([])
  })
})
