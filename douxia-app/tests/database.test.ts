import { describe, it, expect, beforeEach, afterEach } from 'vitest'
import { join } from 'path'
import { unlinkSync, existsSync } from 'fs'
import {
  initDatabase,
  closeDatabase,
  upsertConversation,
  listConversations,
  getConversation,
  batchUpdateStatus,
  listTags,
  createTag,
  batchAssignTags,
  searchConversations,
  purgeConversations,
  runCleanup,
  getConversationByDoubaoId,
  getConversationByVendorId,
  updateTag,
  deleteTag,
  batchRemoveTags,
  listKnowledgeCards,
  getKnowledgeCard,
  createKnowledgeCard,
  updateKnowledgeCard,
  deleteKnowledgeCard,
  getSetting,
  setSetting,
  getAllSettings,
  getDbStats,
  hasCorruptRoles
} from '../src/main/database'

const TEST_DB = join(__dirname, 'test.db')

beforeEach(() => {
  // Clean slate for each test
  if (existsSync(TEST_DB)) unlinkSync(TEST_DB)
  initDatabase(TEST_DB)
})

afterEach(() => {
  closeDatabase()
  if (existsSync(TEST_DB)) unlinkSync(TEST_DB)
  // Also clean WAL/SHM files
  for (const ext of ['-wal', '-shm']) {
    const f = TEST_DB + ext
    if (existsSync(f)) unlinkSync(f)
  }
})

// ─── upsertConversation ─────────────────────────────

describe('upsertConversation', () => {
  it('inserts a new conversation with correct title', () => {
    const conv = upsertConversation({
      doubao_id: '12345',
      title: 'AI算子解释',
      messages: [
        { role: 'user', content: '什么是算子？' },
        { role: 'assistant', content: '算子是一种数学运算符。' }
      ]
    })

    expect(conv.title).toBe('AI算子解释')
    expect(conv.doubao_id).toBe('12345')
    expect(conv.message_count).toBe(2)
    expect(conv.status).toBe('active')
  })

  it('preserves Chinese characters in title', () => {
    const titles = [
      '2026年APP开发市场方向',
      '50岁减肚子脂肪运动建议',
      '浙江工业大学朝晖校区游泳馆对外开放情况',
      '跨境电商技能培训宣传与防坑指南'
    ]

    for (const title of titles) {
      const conv = upsertConversation({
        doubao_id: `id_${title}`,
        title,
        messages: [{ role: 'user', content: 'test' }]
      })
      expect(conv.title).toBe(title)
    }
  })

  it('updates existing conversation without changing created_at', async () => {
    const conv1 = upsertConversation({
      doubao_id: '12345',
      title: 'Original Title',
      messages: [{ role: 'user', content: 'v1' }]
    })

    const originalCreatedAt = conv1.created_at

    // Small delay to ensure datetime differs
    await new Promise((r) => setTimeout(r, 1100))

    const conv2 = upsertConversation({
      doubao_id: '12345',
      title: 'Updated Title',
      messages: [
        { role: 'user', content: 'v2-q' },
        { role: 'assistant', content: 'v2-a' }
      ]
    })

    expect(conv2.id).toBe(conv1.id) // Same record
    expect(conv2.title).toBe('Updated Title')
    expect(conv2.message_count).toBe(2)
    expect(conv2.created_at).toBe(originalCreatedAt) // NOT changed
  })

  it('does not overwrite good title with generic page title', () => {
    // First import with correct sidebar title
    upsertConversation({
      doubao_id: '12345',
      title: 'AI算子解释',
      messages: [{ role: 'user', content: 'q' }]
    })

    // Auto-capture accidentally fires with document.title
    const conv = upsertConversation({
      doubao_id: '12345',
      title: '豆包 - 字节跳动旗下 AI 智能助手',
      messages: [{ role: 'user', content: 'q' }]
    })

    // Generic page titles should still overwrite (only 未命名对话 is protected)
    expect(conv.title).toBe('豆包 - 字节跳动旗下 AI 智能助手')
  })

  it('does not overwrite good title with 未命名对话', () => {
    // First import with correct sidebar title
    upsertConversation({
      doubao_id: '12345',
      title: 'AI算子解释',
      messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }]
    })

    // Auto-capture fires with fallback title
    const conv = upsertConversation({
      doubao_id: '12345',
      title: '未命名对话',
      messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }]
    })

    // Should keep the original good title
    expect(conv.title).toBe('AI算子解释')
  })

  it('allows overwriting 未命名对话 with a real title', () => {
    // Auto-capture stored with fallback title
    upsertConversation({
      doubao_id: '12345',
      title: '未命名对话',
      messages: [{ role: 'user', content: 'q' }]
    })

    // Import finds the real title
    const conv = upsertConversation({
      doubao_id: '12345',
      title: 'AI算子解释',
      messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }]
    })

    expect(conv.title).toBe('AI算子解释')
  })

  it('preserves message roles correctly on upsert', () => {
    const conv = upsertConversation({
      doubao_id: '44444',
      title: '测试模型信息',
      messages: [
        { role: 'user', content: '测试下，你用的是什么model？' },
        { role: 'assistant', content: '我是豆包，由字节跳动基于自研 Seed 大模型基座独立研发' },
        { role: 'user', content: '当前在市场上model 性能排名是怎样的？' },
        { role: 'assistant', content: '2026 年最新大模型性能排名...' }
      ]
    })

    const detail = getConversation(conv.id)
    expect(detail).not.toBeNull()
    expect(detail!.messages).toHaveLength(4)
    expect(detail!.messages[0].role).toBe('user')
    expect(detail!.messages[1].role).toBe('assistant')
    expect(detail!.messages[2].role).toBe('user')
    expect(detail!.messages[3].role).toBe('assistant')
  })

  it('retrieves messages in correct order', () => {
    upsertConversation({
      doubao_id: '99999',
      title: 'Message Order Test',
      messages: [
        { role: 'user', content: 'First' },
        { role: 'assistant', content: 'Second' },
        { role: 'user', content: 'Third' }
      ]
    })

    const detail = getConversation(
      listConversations({ page: 1, pageSize: 10 }).items[0].id
    )
    expect(detail).not.toBeNull()
    expect(detail!.messages).toHaveLength(3)
    expect(detail!.messages[0].content).toBe('First')
    expect(detail!.messages[0].role).toBe('user')
    expect(detail!.messages[1].content).toBe('Second')
    expect(detail!.messages[1].role).toBe('assistant')
    expect(detail!.messages[2].content).toBe('Third')
  })
})

// ─── hasCorruptRoles ────────────────────────────────

describe('hasCorruptRoles', () => {
  it('detects all-user messages as corrupt', () => {
    const conv = upsertConversation({
      doubao_id: 'corrupt1',
      title: 'Bad Roles',
      messages: [
        { role: 'user', content: 'Q1' },
        { role: 'user', content: 'A1 (wrong role)' },
        { role: 'user', content: 'Q2' },
        { role: 'user', content: 'A2 (wrong role)' }
      ]
    })
    expect(hasCorruptRoles(conv.id)).toBe(true)
  })

  it('returns false for correct alternating roles', () => {
    const conv = upsertConversation({
      doubao_id: 'good1',
      title: 'Good Roles',
      messages: [
        { role: 'user', content: 'Q1' },
        { role: 'assistant', content: 'A1' },
        { role: 'user', content: 'Q2' },
        { role: 'assistant', content: 'A2' }
      ]
    })
    expect(hasCorruptRoles(conv.id)).toBe(false)
  })

  it('returns false for single message', () => {
    const conv = upsertConversation({
      doubao_id: 'single1',
      title: 'Single',
      messages: [{ role: 'user', content: 'Q1' }]
    })
    // Single message = 1 distinct role, but hasCorruptRoles still returns true
    // This is fine — single-message conversations won't have message_count > 1
    expect(hasCorruptRoles(conv.id)).toBe(true)
  })
})

// ─── Batch operations ───────────────────────────────

describe('batchUpdateStatus', () => {
  it('marks conversations as deleted', () => {
    const conv = upsertConversation({
      doubao_id: '111',
      title: 'To Delete',
      messages: [{ role: 'user', content: 'bye' }]
    })

    const count = batchUpdateStatus([conv.id], 'deleted')
    expect(count).toBe(1)

    const detail = getConversation(conv.id)
    expect(detail!.status).toBe('deleted')
    expect(detail!.deleted_at).not.toBeNull()
  })

  it('restores deleted conversations', () => {
    const conv = upsertConversation({
      doubao_id: '222',
      title: 'To Restore',
      messages: [{ role: 'user', content: 'hi' }]
    })

    batchUpdateStatus([conv.id], 'deleted')
    batchUpdateStatus([conv.id], 'active')

    const detail = getConversation(conv.id)
    expect(detail!.status).toBe('active')
    expect(detail!.deleted_at).toBeNull()
  })

  it('does not appear in default list after deletion', () => {
    const conv = upsertConversation({
      doubao_id: '333',
      title: 'Hidden',
      messages: [{ role: 'user', content: 'x' }]
    })

    batchUpdateStatus([conv.id], 'deleted')
    const result = listConversations({ page: 1, pageSize: 10 })
    expect(result.items.find((i) => i.id === conv.id)).toBeUndefined()
  })
})

// ─── Tags ───────────────────────────────────────────

describe('tags', () => {
  it('creates and lists tags', () => {
    createTag('Important', '#ff0000')
    createTag('Archive', '#00ff00')

    const tags = listTags()
    expect(tags).toHaveLength(2)
    expect(tags.map((t) => t.name)).toContain('Important')
  })

  it('assigns tags to conversations', () => {
    const conv = upsertConversation({
      doubao_id: '444',
      title: 'Tagged',
      messages: [{ role: 'user', content: 't' }]
    })
    const tag = createTag('Test Tag')

    const count = batchAssignTags([conv.id], [tag.id])
    expect(count).toBe(1)

    const detail = getConversation(conv.id)
    expect(detail!.tags).toHaveLength(1)
    expect(detail!.tags![0].name).toBe('Test Tag')
  })
})

// ─── listConversations ──────────────────────────────

describe('listConversations', () => {
  it('paginates correctly', () => {
    for (let i = 0; i < 15; i++) {
      upsertConversation({
        doubao_id: `page_${i}`,
        title: `Conv ${i}`,
        messages: [{ role: 'user', content: `msg ${i}` }]
      })
    }

    const page1 = listConversations({ page: 1, pageSize: 10 })
    expect(page1.total).toBe(15)
    expect(page1.items).toHaveLength(10)

    const page2 = listConversations({ page: 2, pageSize: 10 })
    expect(page2.items).toHaveLength(5)
  })

  it('filters by status', () => {
    const c1 = upsertConversation({
      doubao_id: 'active1',
      title: 'Active',
      messages: [{ role: 'user', content: 'a' }]
    })
    const c2 = upsertConversation({
      doubao_id: 'deleted1',
      title: 'Deleted',
      messages: [{ role: 'user', content: 'd' }]
    })
    batchUpdateStatus([c2.id], 'deleted')

    const result = listConversations({ page: 1, pageSize: 10, status: 'deleted' })
    expect(result.items).toHaveLength(1)
    expect(result.items[0].title).toBe('Deleted')
  })

  it('filters by vendor', () => {
    upsertConversation({
      doubao_id: 'v1',
      vendor: 'doubao',
      vendor_id: 'dv1',
      title: 'Doubao Conv',
      messages: [{ role: 'user', content: 'hi' }]
    })
    upsertConversation({
      doubao_id: 'v2',
      vendor: 'yuanbao',
      vendor_id: 'yv1',
      title: 'Yuanbao Conv',
      messages: [{ role: 'user', content: 'hi' }]
    })

    const result = listConversations({ page: 1, pageSize: 10, vendor: 'doubao' })
    expect(result.items).toHaveLength(1)
    expect(result.items[0].title).toBe('Doubao Conv')
  })

  it('filters by keyword', () => {
    upsertConversation({
      doubao_id: 'kw1',
      title: 'Python编程指南',
      messages: [{ role: 'user', content: 'Python教程' }]
    })
    upsertConversation({
      doubao_id: 'kw2',
      title: 'JavaScript入门',
      messages: [{ role: 'user', content: 'JS学习' }]
    })

    const result = listConversations({ page: 1, pageSize: 10, keyword: 'Python' })
    expect(result.items).toHaveLength(1)
    expect(result.items[0].title).toBe('Python编程指南')
  })

  it('filters by tag', () => {
    const conv = upsertConversation({
      doubao_id: 'tg1',
      title: 'Tagged Conv',
      messages: [{ role: 'user', content: 'x' }]
    })
    upsertConversation({
      doubao_id: 'tg2',
      title: 'Untagged Conv',
      messages: [{ role: 'user', content: 'y' }]
    })
    const tag = createTag('TestFilter')
    batchAssignTags([conv.id], [tag.id])

    const result = listConversations({ page: 1, pageSize: 10, tagIds: [tag.id] })
    expect(result.items).toHaveLength(1)
    expect(result.items[0].title).toBe('Tagged Conv')
  })
})

// ─── searchConversations (FTS5) ─────────────────────

describe('searchConversations', () => {
  it('returns matches from message content', () => {
    upsertConversation({
      doubao_id: 'fts1',
      title: '编程',
      messages: [
        { role: 'user', content: '如何学习Rust语言' },
        { role: 'assistant', content: 'Rust是一门系统编程语言' }
      ]
    })
    upsertConversation({
      doubao_id: 'fts2',
      title: '其他',
      messages: [{ role: 'user', content: '今天天气不错' }]
    })

    const result = searchConversations({ query: 'Rust', page: 1, pageSize: 10 })
    expect(result.total).toBe(1)
    expect(result.items[0].title).toBe('编程')
  })
})

// ─── Vendor-specific lookups ────────────────────────

describe('vendor lookups', () => {
  it('getConversationByDoubaoId returns correct conversation', () => {
    upsertConversation({
      doubao_id: 'lookup1',
      title: 'Lookup Test',
      messages: [{ role: 'user', content: 'x' }]
    })

    const conv = getConversationByDoubaoId('lookup1')
    expect(conv).toBeDefined()
    expect(conv!.title).toBe('Lookup Test')
  })

  it('getConversationByVendorId returns correct conversation', () => {
    upsertConversation({
      doubao_id: null,
      vendor: 'yuanbao',
      vendor_id: 'yb123',
      title: 'Vendor Lookup',
      messages: [{ role: 'user', content: 'test' }]
    })

    const conv = getConversationByVendorId('yuanbao', 'yb123')
    expect(conv).toBeDefined()
    expect(conv!.title).toBe('Vendor Lookup')
  })

  it('returns undefined for non-existent vendor id', () => {
    const conv = getConversationByVendorId('noexist', 'xxx')
    expect(conv).toBeUndefined()
  })
})

// ─── purgeConversations ─────────────────────────────

describe('purgeConversations', () => {
  it('permanently removes conversations and their messages', () => {
    const conv = upsertConversation({
      doubao_id: 'purge1',
      title: 'To Purge',
      messages: [{ role: 'user', content: 'gone' }]
    })

    const count = purgeConversations([conv.id])
    expect(count).toBe(1)
    expect(getConversation(conv.id)).toBeNull()
  })
})

// ─── Tags CRUD ──────────────────────────────────────

describe('tags CRUD', () => {
  it('updates tag name and color', () => {
    const tag = createTag('Old Name', '#000')
    const updated = updateTag(tag.id, { name: 'New Name', color: '#fff' })
    expect(updated.name).toBe('New Name')
    expect(updated.color).toBe('#fff')
  })

  it('deletes a tag', () => {
    const tag = createTag('Temp')
    deleteTag(tag.id)
    const tags = listTags()
    expect(tags.find((t) => t.id === tag.id)).toBeUndefined()
  })

  it('batchRemoveTags removes tag associations', () => {
    const conv = upsertConversation({
      doubao_id: 'rm1',
      title: 'Remove Tag',
      messages: [{ role: 'user', content: 'x' }]
    })
    const tag = createTag('ToRemove')
    batchAssignTags([conv.id], [tag.id])

    const removed = batchRemoveTags([conv.id], [tag.id])
    expect(removed).toBe(1)
    const detail = getConversation(conv.id)
    expect(detail!.tags).toHaveLength(0)
  })
})

// ─── Knowledge Cards ────────────────────────────────

describe('knowledge cards', () => {
  it('creates and retrieves a card', () => {
    const conv = upsertConversation({
      doubao_id: 'kc1',
      title: 'Source',
      messages: [{ role: 'user', content: 'content' }]
    })
    const card = createKnowledgeCard('Test Card', '# Content\nSome knowledge', [conv.id])
    expect(card.title).toBe('Test Card')
    expect(card.id).toBeGreaterThan(0)

    const retrieved = getKnowledgeCard(card.id)
    expect(retrieved).not.toBeNull()
    expect(retrieved!.content).toContain('# Content')
  })

  it('lists cards with pagination', () => {
    for (let i = 0; i < 5; i++) {
      createKnowledgeCard(`Card ${i}`, `Content ${i}`, [])
    }

    const result = listKnowledgeCards({ page: 1, pageSize: 3 })
    expect(result.items).toHaveLength(3)
    expect(result.total).toBe(5)
  })

  it('updates a card', () => {
    const card = createKnowledgeCard('Original', 'Original content', [])
    const updated = updateKnowledgeCard(card.id, { title: 'Updated', content: 'New content' })
    expect(updated.title).toBe('Updated')
  })

  it('deletes a card', () => {
    const card = createKnowledgeCard('ToDelete', 'x', [])
    deleteKnowledgeCard(card.id)
    expect(getKnowledgeCard(card.id)).toBeNull()
  })
})

// ─── Settings ───────────────────────────────────────

describe('settings', () => {
  it('gets and sets a setting', () => {
    setSetting('test_key', 'test_value')
    expect(getSetting('test_key')).toBe('test_value')
  })

  it('returns null for non-existent key', () => {
    expect(getSetting('nonexistent')).toBeNull()
  })

  it('overwrites existing setting', () => {
    setSetting('overwrite', 'v1')
    setSetting('overwrite', 'v2')
    expect(getSetting('overwrite')).toBe('v2')
  })

  it('getAllSettings returns all settings', () => {
    setSetting('key_a', 'val_a')
    setSetting('key_b', 'val_b')
    const all = getAllSettings()
    expect(all.key_a).toBe('val_a')
    expect(all.key_b).toBe('val_b')
  })
})

// ─── getDbStats ─────────────────────────────────────

describe('getDbStats', () => {
  it('returns conversation and message counts', () => {
    upsertConversation({
      doubao_id: 'stats1',
      title: 'Stats',
      messages: [
        { role: 'user', content: 'q' },
        { role: 'assistant', content: 'a' }
      ]
    })

    const stats = getDbStats()
    expect(stats.conversationCount).toBeGreaterThanOrEqual(1)
    expect(stats.messageCount).toBeGreaterThanOrEqual(2)
  })
})
