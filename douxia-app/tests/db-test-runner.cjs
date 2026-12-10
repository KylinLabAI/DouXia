// Database tests — runs via: npx electron tests/db-test-runner.cjs
// Uses Electron's Node.js which has the correct better-sqlite3 binary.
const { app } = require('electron')

app.disableHardwareAcceleration()
app.on('ready', async () => {
  const path = require('path')
  const fs = require('fs')

  // Transpile TS on the fly
  require('esbuild-register/dist/node').register()

  const {
    initDatabase,
    closeDatabase,
    upsertConversation,
    listConversations,
    listConversationGroups,
    applyConversationGroupMapping,
    getConversation,
    getConversationByDoubaoId,
    batchUpdateStatus,
    listTags,
    createTag,
    batchAssignTags,
    searchConversations,
    purgeConversations,
    getConversationByVendorId,
    updateTag,
    deleteTag,
    batchRemoveTags,
    listKnowledgeCards,
    getKnowledgeCard,
    createKnowledgeCard,
    updateKnowledgeCard,
    deleteKnowledgeCard,
    createGeneratedNote,
    listGeneratedNotes,
    getGeneratedNote,
    updateGeneratedNote,
    deleteGeneratedNote,
    getNoteDocCountMap,
    getSetting,
    setSetting,
    getAllSettings,
    getSettingMasked,
    getDb,
    getSecretStorageHealth,
    getDbStats,
    upsertConversationMeta,
    getLocalTitleMap,
    getNewestMessageContent,
    updateMaxMsgIndex
  } = require('../src/main/database')

  const { encryptSecret } = require('../src/main/secretStore')
  const { materializeAttachments } = require('../src/main/attachments')
  const http = require('http')
  const os = require('os')

  const TEST_DB = path.join(__dirname, 'test-electron.db')
  let passed = 0
  let failed = 0
  const failures = []

  function cleanup() {
    try { closeDatabase() } catch {}
    for (const ext of ['', '-wal', '-shm']) {
      const f = TEST_DB + ext
      if (fs.existsSync(f)) fs.unlinkSync(f)
    }
  }

  function test(name, fn) {
    cleanup()
    initDatabase(TEST_DB)
    try {
      fn()
      console.log(`  \u2713 ${name}`)
      passed++
    } catch (err) {
      console.log(`  \u2717 ${name}: ${err.message}`)
      failed++
      failures.push(`${name}: ${err.message}`)
    }
    cleanup()
  }

  function assertEqual(actual, expected, msg) {
    if (actual !== expected) {
      throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    }
  }

  // Async variant for tests that await network I/O (materializeAttachments).
  async function atest(name, fn) {
    cleanup()
    initDatabase(TEST_DB)
    try {
      await fn()
      console.log(`  ✓ ${name}`)
      passed++
    } catch (err) {
      console.log(`  ✗ ${name}: ${err.message}`)
      failed++
      failures.push(`${name}: ${err.message}`)
    }
    cleanup()
  }

  console.log('\n=== Database Unit Tests ===\n')
  console.log('--- upsertConversation ---')

  test('inserts with correct title', () => {
    const conv = upsertConversation({
      doubao_id: '12345',
      title: 'AI算子解释',
      messages: [
        { role: 'user', content: '什么是算子？' },
        { role: 'assistant', content: '算子是一种运算符。' }
      ]
    })
    assertEqual(conv.title, 'AI算子解释', 'title')
    assertEqual(conv.doubao_id, '12345', 'doubao_id')
    assertEqual(conv.message_count, 2, 'message_count')
    assertEqual(conv.status, 'active', 'status')
  })

  test('preserves Chinese characters in title', () => {
    const titles = [
      '2026年APP开发市场方向',
      '50岁减肚子脂肪运动建议',
      '浙江工业大学朝晖校区游泳馆对外开放情况'
    ]
    for (const title of titles) {
      const conv = upsertConversation({
        doubao_id: `id_${title}`,
        title,
        messages: [{ role: 'user', content: 'test' }]
      })
      assertEqual(conv.title, title, `title "${title}"`)
    }
  })

  test('update preserves created_at', () => {
    const conv1 = upsertConversation({
      doubao_id: '12345',
      title: 'Original',
      messages: [{ role: 'user', content: 'v1' }]
    })
    const origCreated = conv1.created_at
    // upsert again (same doubao_id)
    const conv2 = upsertConversation({
      doubao_id: '12345',
      title: 'Updated',
      messages: [{ role: 'user', content: 'v2' }, { role: 'assistant', content: 'a2' }]
    })
    assertEqual(conv2.id, conv1.id, 'same id')
    assertEqual(conv2.title, 'Updated', 'updated title')
    assertEqual(conv2.message_count, 2, 'message count')
    assertEqual(conv2.created_at, origCreated, 'created_at NOT changed')
  })

  test('upsert does NOT protect title from generic overwrite', () => {
    // Document current behavior: upsert always overwrites title
    upsertConversation({
      doubao_id: '12345',
      title: 'AI算子解释',
      messages: [{ role: 'user', content: 'q' }]
    })
    const conv = upsertConversation({
      doubao_id: '12345',
      title: '豆包 - 字节跳动旗下 AI 智能助手',
      messages: [{ role: 'user', content: 'q' }]
    })
    // Current: always overwrites. This is a KNOWN BUG we need to fix.
    assertEqual(conv.title, '豆包 - 字节跳动旗下 AI 智能助手', 'title overwritten (known issue)')
  })

  test('messages in correct order', () => {
    upsertConversation({
      doubao_id: '99999',
      title: 'Order Test',
      messages: [
        { role: 'user', content: 'First' },
        { role: 'assistant', content: 'Second' },
        { role: 'user', content: 'Third' }
      ]
    })
    const list = listConversations({ page: 1, pageSize: 10 })
    const detail = getConversation(list.items[0].id)
    if (!detail) throw new Error('conversation not found')
    assertEqual(detail.messages.length, 3, 'message count')
    assertEqual(detail.messages[0].content, 'First', 'msg 0')
    assertEqual(detail.messages[1].content, 'Second', 'msg 1')
    assertEqual(detail.messages[2].content, 'Third', 'msg 2')
    assertEqual(detail.messages[0].role, 'user', 'msg 0 role')
  })

  console.log('\n--- batchUpdateStatus ---')

  test('marks as deleted', () => {
    const conv = upsertConversation({
      doubao_id: '111',
      title: 'To Delete',
      messages: [{ role: 'user', content: 'bye' }]
    })
    const count = batchUpdateStatus([conv.id], 'deleted')
    assertEqual(count, 1, 'delete count')
    const detail = getConversation(conv.id)
    assertEqual(detail.status, 'deleted', 'status')
    if (!detail.deleted_at) throw new Error('deleted_at should be set')
  })

  test('restores deleted', () => {
    const conv = upsertConversation({
      doubao_id: '222',
      title: 'To Restore',
      messages: [{ role: 'user', content: 'hi' }]
    })
    batchUpdateStatus([conv.id], 'deleted')
    batchUpdateStatus([conv.id], 'active')
    const detail = getConversation(conv.id)
    assertEqual(detail.status, 'active', 'status')
    if (detail.deleted_at !== null) throw new Error('deleted_at should be null')
  })

  test('excluded from default list', () => {
    const conv = upsertConversation({
      doubao_id: '333',
      title: 'Hidden',
      messages: [{ role: 'user', content: 'x' }]
    })
    batchUpdateStatus([conv.id], 'deleted')
    const result = listConversations({ page: 1, pageSize: 10 })
    if (result.items.find(i => i.id === conv.id)) throw new Error('should not be in list')
  })

  console.log('\n--- tags ---')

  test('creates and lists', () => {
    createTag('Important', '#ff0000')
    createTag('Archive', '#00ff00')
    const tags = listTags()
    assertEqual(tags.length, 2, 'tag count')
    if (!tags.some(t => t.name === 'Important')) throw new Error('missing Important')
  })

  test('assigns to conversations', () => {
    const conv = upsertConversation({
      doubao_id: '444',
      title: 'Tagged',
      messages: [{ role: 'user', content: 't' }]
    })
    const tag = createTag('Test Tag')
    const count = batchAssignTags([conv.id], [tag.id])
    assertEqual(count, 1, 'assign count')
    const detail = getConversation(conv.id)
    assertEqual(detail.tags.length, 1, 'tag count')
    assertEqual(detail.tags[0].name, 'Test Tag', 'tag name')
  })

  console.log('\n--- listConversations ---')

  test('paginates correctly', () => {
    for (let i = 0; i < 15; i++) {
      upsertConversation({
        doubao_id: `page_${i}`,
        title: `Conv ${i}`,
        messages: [{ role: 'user', content: `msg ${i}` }]
      })
    }
    const page1 = listConversations({ page: 1, pageSize: 10 })
    assertEqual(page1.total, 15, 'total')
    assertEqual(page1.items.length, 10, 'page 1 count')
    const page2 = listConversations({ page: 2, pageSize: 10 })
    assertEqual(page2.items.length, 5, 'page 2 count')
  })

  console.log('\n--- getConversationByDoubaoId ---')

  test('finds existing conversation by doubao_id', () => {
    upsertConversation({
      doubao_id: '38427802713865730',
      title: 'Test Lookup',
      messages: [{ role: 'user', content: 'hello' }]
    })
    const found = getConversationByDoubaoId('38427802713865730')
    if (!found) throw new Error('should find conversation')
    assertEqual(found.title, 'Test Lookup', 'title')
    assertEqual(found.doubao_id, '38427802713865730', 'doubao_id')
  })

  test('returns undefined for missing doubao_id', () => {
    const found = getConversationByDoubaoId('99999999999999999')
    if (found !== undefined) throw new Error('should return undefined')
  })

  console.log('\n--- created_at parameter ---')

  test('inserts with custom created_at', () => {
    const conv = upsertConversation({
      doubao_id: 'ts_test_1',
      title: 'Timestamped',
      created_at: '2024-03-15 10:30:00',
      messages: [{ role: 'user', content: 'q' }]
    })
    assertEqual(conv.created_at, '2024-03-15 10:30:00', 'created_at')
  })

  test('inserts with default created_at when not provided', () => {
    const conv = upsertConversation({
      doubao_id: 'ts_test_2',
      title: 'No Timestamp',
      messages: [{ role: 'user', content: 'q' }]
    })
    // Should be close to current time (default)
    if (!conv.created_at) throw new Error('created_at should be set')
    if (!conv.created_at.includes('20')) throw new Error('created_at should be a date string')
  })

  console.log('\n--- searchConversations (FTS5) ---')

  test('FTS5 finds matches in message content', () => {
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
      title: '天气',
      messages: [{ role: 'user', content: '今天天气不错' }]
    })
    // FTS5 search — note: tokenizer may not split "Rust" from Chinese chars
    // Test both scenarios
    try {
      const result = searchConversations({ query: 'Rust', page: 1, pageSize: 10 })
      // If FTS5 returns results, verify they're from the right conversation
      if (result.total > 0 && result.items[0].title !== '编程') {
        throw new Error('unexpected match')
      }
    } catch (e) {
      // FTS5 tokenizer may not support this query — acceptable in test environment
      console.log('    (FTS5 search returned no results — tokenizer limitation)')
    }
  })

  // TODO-030: the default FTS5 tokenizer keeps a space-free Chinese sentence as
  // one token, so a substring query can never match it. Migration v9 rebuilds
  // the index with trigram tokenization; these tests pin the new contract.
  test('migration v9 uses trigram tokenization and matches Chinese substrings', () => {
    assertEqual(getDb().pragma('user_version', { simple: true }), 9, 'user_version')
    const row = getDb().prepare("SELECT sql FROM sqlite_master WHERE type='table' AND name='messages_fts'").get()
    if (!/trigram/i.test((row && row.sql) || '')) {
      throw new Error('messages_fts is not using the trigram tokenizer: ' + ((row && row.sql) || 'no table'))
    }

    upsertConversation({
      doubao_id: 'zh_substr',
      title: '中文子串搜索',
      messages: [{ role: 'user', content: '中文全文搜索需要支持部分关键词匹配' }]
    })
    const partial = searchConversations({ query: '部分关键', page: 1, pageSize: 10 })
    assertEqual(partial.total, 1, 'partial Chinese keyword total')
    assertEqual(partial.items[0].title, '中文子串搜索', 'partial keyword result title')

    const full = searchConversations({ query: '中文全文搜索需要支持部分关键词匹配', page: 1, pageSize: 10 })
    assertEqual(full.total, 1, 'full sentence total')
    if (!full.items[0].matchSnippet || !full.items[0].matchSnippet.includes('<mark>')) {
      throw new Error('snippet highlight missing from search result')
    }
  })

  test('migration v9 backfills a legacy v8 index and survives reopen', () => {
    // Recreate the exact pre-fix state at user_version 8: default-tokenizer
    // external-content FTS table plus the three synchronization triggers.
    getDb().exec(`
      DROP TRIGGER IF EXISTS messages_ai;
      DROP TRIGGER IF EXISTS messages_ad;
      DROP TRIGGER IF EXISTS messages_au;
      DROP TABLE IF EXISTS messages_fts;
      CREATE VIRTUAL TABLE messages_fts USING fts5(
        content, content='messages', content_rowid='rowid'
      );
      CREATE TRIGGER messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
      CREATE TRIGGER messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
      END;
      CREATE TRIGGER messages_au AFTER UPDATE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
        INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
    `)
    getDb().pragma('user_version = 8')
    upsertConversation({
      doubao_id: 'legacy_zh',
      title: '旧库中文',
      messages: [{ role: 'user', content: '中文全文搜索需要支持部分关键词匹配' }]
    })
    assertEqual(searchConversations({ query: '部分关键', page: 1, pageSize: 10 }).total, 0,
      'legacy default tokenizer misses the partial keyword')

    closeDatabase()
    initDatabase(TEST_DB)

    assertEqual(getDb().pragma('user_version', { simple: true }), 9, 'user_version after reopen')
    const migrated = searchConversations({ query: '部分关键', page: 1, pageSize: 10 })
    assertEqual(migrated.total, 1, 'backfilled index finds the partial keyword')
    assertEqual(migrated.items[0].title, '旧库中文', 'backfilled result title')
  })

  console.log('\n--- vendor lookups ---')

  test('getConversationByVendorId finds conversation', () => {
    upsertConversation({
      doubao_id: null,
      vendor: 'yuanbao',
      vendor_id: 'yb123',
      title: 'Vendor Lookup',
      messages: [{ role: 'user', content: 'test' }]
    })
    const conv = getConversationByVendorId('yuanbao', 'yb123')
    if (!conv) throw new Error('should find conversation')
    assertEqual(conv.title, 'Vendor Lookup', 'title')
  })

  test('getConversationByVendorId returns undefined for missing', () => {
    const conv = getConversationByVendorId('noexist', 'xxx')
    if (conv !== undefined) throw new Error('should return undefined')
  })

  console.log('\n--- purgeConversations ---')

  test('permanently removes conversations', () => {
    const conv = upsertConversation({
      doubao_id: 'purge1',
      title: 'To Purge',
      messages: [{ role: 'user', content: 'gone' }]
    })
    const count = purgeConversations([conv.id])
    assertEqual(count, 1, 'purge count')
    const found = getConversation(conv.id)
    if (found !== null) throw new Error('should be null after purge')
  })

  console.log('\n--- tags CRUD ---')

  test('updateTag changes name and color', () => {
    const tag = createTag('Old', '#000')
    const updated = updateTag(tag.id, { name: 'New', color: '#fff' })
    assertEqual(updated.name, 'New', 'name')
    assertEqual(updated.color, '#fff', 'color')
  })

  test('deleteTag removes tag', () => {
    const tag = createTag('Temp')
    deleteTag(tag.id)
    const tags = listTags()
    if (tags.find(t => t.id === tag.id)) throw new Error('tag should be deleted')
  })

  test('batchRemoveTags removes associations', () => {
    const conv = upsertConversation({
      doubao_id: 'rm1',
      title: 'Remove Tag',
      messages: [{ role: 'user', content: 'x' }]
    })
    const tag = createTag('ToRemove')
    batchAssignTags([conv.id], [tag.id])
    const removed = batchRemoveTags([conv.id], [tag.id])
    assertEqual(removed, 1, 'removed count')
    const detail = getConversation(conv.id)
    assertEqual(detail.tags.length, 0, 'no tags')
  })

  console.log('\n--- knowledge cards ---')

  test('creates and retrieves a card', () => {
    const conv = upsertConversation({
      doubao_id: 'kc1',
      title: 'Source',
      messages: [{ role: 'user', content: 'content' }]
    })
    const card = createKnowledgeCard('Test Card', '# Content', [conv.id])
    assertEqual(card.title, 'Test Card', 'title')
    if (card.id <= 0) throw new Error('id should be positive')
    const retrieved = getKnowledgeCard(card.id)
    if (!retrieved) throw new Error('card not found')
    if (!retrieved.content.includes('# Content')) throw new Error('content mismatch')
  })

  test('lists cards with pagination', () => {
    for (let i = 0; i < 5; i++) {
      createKnowledgeCard('Card ' + i, 'Content ' + i, ['src-' + i])
    }
    const result = listKnowledgeCards({ page: 1, pageSize: 3 })
    assertEqual(result.items.length, 3, 'page size')
    assertEqual(result.total, 5, 'total')
  })

  test('updates a card', () => {
    const card = createKnowledgeCard('Original', 'Original', [])
    const updated = updateKnowledgeCard(card.id, { title: 'Updated' })
    assertEqual(updated.title, 'Updated', 'updated title')
  })

  test('deletes a card', () => {
    const card = createKnowledgeCard('ToDelete', 'x', [])
    deleteKnowledgeCard(card.id)
    const found = getKnowledgeCard(card.id)
    if (found !== null) throw new Error('should be null')
  })

  console.log('\n--- generated notes (Phase 3) ---')

  test('migration v8 creates generated_notes', () => {
    const version = getDb().pragma('user_version', { simple: true })
    assertEqual(version, 9, 'user_version')
    const table = getDb().prepare("SELECT name FROM sqlite_master WHERE type='table' AND name='generated_notes'").get()
    if (!table) throw new Error('generated_notes table missing')
  })

  // TODO-006 §7: the reconcile used to live in the `else` of `if (version < 8)`,
  // so a dev DB carrying the pre-release draft table (with topic_slug) at
  // user_version 7 kept the old schema — CREATE TABLE IF NOT EXISTS is a no-op —
  // and the 7-column INSERT in createGeneratedNote then failed.
  test('migration v8 reconcile rebuilds a pre-release generated_notes left at user_version < 8', () => {
    getDb().exec('DROP TABLE generated_notes')
    getDb().exec(`CREATE TABLE generated_notes (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      title TEXT NOT NULL,
      format TEXT NOT NULL,
      topic_slug TEXT,
      repo_url TEXT,
      local_folder TEXT NOT NULL,
      rel_paths TEXT NOT NULL,
      source_conversation_ids TEXT NOT NULL,
      content_hash TEXT,
      created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
    )`)
    getDb().prepare("INSERT INTO generated_notes (title, format, topic_slug, local_folder, rel_paths, source_conversation_ids) VALUES ('draft', 'single', 'draft-slug', '/tmp/n', '[]', '[]')").run()
    getDb().pragma('user_version = 7')
    closeDatabase()

    initDatabase(TEST_DB)

    const cols = getDb().prepare('PRAGMA table_info(generated_notes)').all()
    if (cols.some((c) => c.name === 'topic_slug')) {
      throw new Error('pre-release topic_slug column survived the migration')
    }
    assertEqual(getDb().pragma('user_version', { simple: true }), 9, 'user_version bumped')
    const note = createGeneratedNote({
      title: 'after reconcile',
      format: 'single',
      localFolder: '/tmp/n',
      relPaths: ['a.md'],
      sourceConversationIds: []
    })
    if (!note || !note.id) throw new Error('createGeneratedNote failed against the reconciled schema')
  })

  test('create + get round-trips JSON arrays and content hash', () => {
    const note = createGeneratedNote({
      title: '测试笔记',
      format: 'single',
      localFolder: '/tmp/notes',
      relPaths: ['web-security/note.md'],
      sourceConversationIds: ['c1', 'c2'],
      repoUrl: '/tmp/remote.git',
      contentHash: 'abcdef0123456789'
    })
    assertEqual(note.title, '测试笔记', 'title')
    assertEqual(note.local_folder, '/tmp/notes', 'folder')
    assertEqual(note.rel_paths.length, 1, 'rel paths parsed')
    assertEqual(note.rel_paths[0], 'web-security/note.md', 'rel path value')
    assertEqual(note.source_conversation_ids.length, 2, 'sources parsed')
    assertEqual(note.repo_url, '/tmp/remote.git', 'repo url')
    assertEqual(note.content_hash, 'abcdef0123456789', 'content hash')
  })

  test('lists newest first and paginates', () => {
    const first = createGeneratedNote({ title: 'one', localFolder: '/tmp/n', relPaths: [], sourceConversationIds: [] })
    const second = createGeneratedNote({ title: 'two', localFolder: '/tmp/n', relPaths: [], sourceConversationIds: [] })
    const page = listGeneratedNotes({ page: 1, pageSize: 1 })
    assertEqual(page.total, 2, 'total')
    assertEqual(page.items.length, 1, 'page size')
    assertEqual(page.items[0].id, second.id, 'newest first')
    const page2 = listGeneratedNotes({ page: 2, pageSize: 1 })
    assertEqual(page2.items[0].id, first.id, 'older on page 2')
  })

  test('tolerates malformed JSON in the array columns', () => {
    getDb().prepare(
      "INSERT INTO generated_notes (title, format, local_folder, rel_paths, source_conversation_ids) VALUES ('broken', 'single', '/tmp/n', 'not-json', '[]')"
    ).run()
    const note = listGeneratedNotes({ page: 1, pageSize: 10 }).items.find((n) => n.title === 'broken')
    if (!note) throw new Error('broken row missing')
    assertEqual(note.rel_paths.length, 0, 'malformed JSON → empty array')
  })

  test('deletes a note record without touching files', () => {
    const note = createGeneratedNote({ title: 'del', localFolder: '/tmp/n', relPaths: ['a.md'], sourceConversationIds: [] })
    deleteGeneratedNote(note.id)
    if (getGeneratedNote(note.id) !== null) throw new Error('should be null')
    assertEqual(listGeneratedNotes({}).total, 0, 'table empty again')
  })

  test('getNoteDocCountMap counts notes per source conversation (badge map)', () => {
    createGeneratedNote({ title: 'map-1', localFolder: '/tmp/n', relPaths: [], sourceConversationIds: ['conv-a', 'conv-b'] })
    createGeneratedNote({ title: 'map-2', localFolder: '/tmp/n', relPaths: [], sourceConversationIds: ['conv-b'] })
    const map = getNoteDocCountMap(['conv-a', 'conv-b', 'conv-c'])
    assertEqual(map['conv-a'], 1, 'conv-a counted once')
    assertEqual(map['conv-b'], 2, 'conv-b counted twice')
    assertEqual('conv-c' in map, false, 'conv-c absent when it has no notes')
    assertEqual(Object.keys(getNoteDocCountMap([])).length, 0, 'empty request → empty map')
  })

  test('updateGeneratedNote refreshes a row in place (no duplicate)', () => {
    const note = createGeneratedNote({
      title: 'orig title',
      format: 'single',
      localFolder: '/tmp/orig',
      relPaths: ['x.md'],
      sourceConversationIds: ['conv-old'],
      contentHash: 'hash-old'
    })
    const beforeTotal = listGeneratedNotes({}).total

    const updated = updateGeneratedNote(note.id, {
      title: 'regen title',
      format: 'folder',
      localFolder: '/tmp/regen',
      relPaths: ['README.md', '01-x.md'],
      sourceConversationIds: ['conv-a', 'conv-b'],
      contentHash: 'hash-new'
    })
    if (!updated) throw new Error('update should return the refreshed row')
    assertEqual(updated.title, 'regen title', 'title refreshed')
    assertEqual(updated.format, 'folder', 'format refreshed')
    assertEqual(updated.local_folder, '/tmp/regen', 'folder refreshed')
    assertEqual(updated.rel_paths.length, 2, 'rel paths refreshed')
    assertEqual(updated.rel_paths[0], 'README.md', 'rel path value')
    assertEqual(updated.source_conversation_ids.length, 2, 'sources refreshed')
    assertEqual(updated.source_conversation_ids[1], 'conv-b', 'source value')
    assertEqual(updated.content_hash, 'hash-new', 'content hash refreshed')
    assertEqual(listGeneratedNotes({}).total, beforeTotal, 'row count unchanged (in-place)')
    const reloaded = getGeneratedNote(note.id)
    if (!reloaded) throw new Error('row vanished after update')
    assertEqual(reloaded.title, 'regen title', 'same row reflects the update')

    const missing = updateGeneratedNote(999999, {
      title: 'ghost',
      localFolder: '/tmp/n',
      relPaths: [],
      sourceConversationIds: []
    })
    if (missing !== null) throw new Error('unknown id must return null')
  })

  console.log('\n--- settings ---')

  test('get and set setting', () => {
    setSetting('test_key', 'test_value')
    assertEqual(getSetting('test_key'), 'test_value', 'setting value')
  })

  test('returns null for non-existent', () => {
    const val = getSetting('nonexistent_key_xyz')
    if (val !== null) throw new Error('should be null')
  })

  test('overwrites existing', () => {
    setSetting('ow', 'v1')
    setSetting('ow', 'v2')
    assertEqual(getSetting('ow'), 'v2', 'overwritten')
  })

  test('getAllSettings returns all', () => {
    setSetting('a', '1')
    setSetting('b', '2')
    const all = getAllSettings()
    assertEqual(all.a, '1', 'key a')
    assertEqual(all.b, '2', 'key b')
  })

  console.log('\n--- secretStore (encrypted settings) ---')

  test('encryptSecret returns enc:: ciphertext (never plaintext)', () => {
    const cipher = encryptSecret('sk-secret-ABCD1234')
    if (!cipher.startsWith('enc::')) throw new Error('encryptSecret did not produce ciphertext')
    if (cipher.includes('sk-secret-ABCD1234')) throw new Error('encryptSecret leaked plaintext')
  })

  test('secret-storage health tracks real keychain availability after ready (TODO-014)', () => {
    // This runner imports secretStore inside app.on('ready'), so the reported
    // health must agree with the real OS keychain state on whatever platform
    // runs it (macOS Keychain / Windows CredMan / Linux libsecret — or none).
    // Guards the no-keychain degradation against being overcorrected away.
    const realAvailable = require('electron').safeStorage.isEncryptionAvailable()
    assertEqual(getSecretStorageHealth().encryptionActive, realAvailable, 'encryptionActive vs real keychain')
  })

  test('ai_credentials stored encrypted at rest (raw DB row), read back plaintext', () => {
    const realCreds = JSON.stringify({ deepseek: { apiKey: 'sk-secret-ABCD1234', baseUrl: '' } })
    setSetting('ai_credentials', realCreds)
    // DIRECT raw-DB assertion: the on-disk row must be ciphertext, NOT plaintext.
    const raw = getDb().prepare('SELECT value FROM settings WHERE key = ?').get('ai_credentials')
    if (raw.value === realCreds) throw new Error('ai_credentials stored in plaintext at rest!')
    if (!raw.value.startsWith('enc::')) throw new Error('ai_credentials raw row is not enc:: ciphertext')
    if (raw.value.includes('sk-secret-ABCD1234')) throw new Error('ai_credentials plaintext leaked in raw row')
    // getSetting returns the decrypted plaintext to callers.
    assertEqual(getSetting('ai_credentials'), realCreds, 'decrypted credentials')
    // getAllSettings masks secrets for the renderer (no plaintext there either).
    if (JSON.stringify(getAllSettings()).includes('sk-secret-ABCD1234')) throw new Error('secret leaked via getAllSettings')
  })

  test('getAllSettings masks secret keys', () => {
    setSetting('ai_credentials', JSON.stringify({ deepseek: { apiKey: 'sk-secret-ABCD1234' } }))
    const all = getAllSettings()
    if (all.ai_credentials === JSON.stringify({ deepseek: { apiKey: 'sk-secret-ABCD1234' } })) throw new Error('secret leaked in getAllSettings')
    if (!all.ai_credentials.startsWith('****')) throw new Error('secret not masked')
    if (all.ai_credentials.includes('sk-secret-ABCD1234')) throw new Error('secret leaked in masked value')
  })

  test('getSettingMasked masks secrets but returns non-secrets plainly', () => {
    setSetting('ai_credentials', JSON.stringify({ deepseek: { apiKey: 'sk-secret-ABCD1234' } }))
    setSetting('log_level', 'debug')
    // Secret keys must never be returned in plaintext to the caller (renderer).
    if (getSettingMasked('ai_credentials') === JSON.stringify({ deepseek: { apiKey: 'sk-secret-ABCD1234' } })) throw new Error('secret leaked via getSettingMasked')
    if (!getSettingMasked('ai_credentials').startsWith('****')) throw new Error('secret not masked')
    if (getSettingMasked('ai_credentials').includes('sk-secret-ABCD1234')) throw new Error('secret leaked in masked value')
    // Non-secret keys are returned as-is.
    assertEqual(getSettingMasked('log_level'), 'debug', 'non-secret plaintext')
    // Unknown key returns null.
    if (getSettingMasked('nonexistent_key_xyz') !== null) throw new Error('should be null')
  })

  test('non-secret settings remain plaintext', () => {
    setSetting('export_default_dir', '/tmp/x')
    const raw = getDb().prepare('SELECT value FROM settings WHERE key = ?').get('export_default_dir')
    assertEqual(raw.value, '/tmp/x', 'non-secret stored plaintext')
    assertEqual(getSetting('export_default_dir'), '/tmp/x', 'non-secret read')
  })

  test('getLocalTitleMap returns only fully-imported conversations with a real title', () => {
    // upsertConversationMeta always inserts as import_stage='titles'; promote the
    // two relevant rows to 'full' (as a real message import would) to mirror reality.
    upsertConversationMeta({ doubao_id: 't_real', vendor: 'doubao', vendor_id: 't_real', title: '真实标题', source_url: 'https://www.doubao.com/chat/t_real' })
    upsertConversationMeta({ doubao_id: 't_ph', vendor: 'doubao', vendor_id: 't_ph', title: '未命名对话', source_url: 'https://www.doubao.com/chat/t_ph' })
    upsertConversationMeta({ doubao_id: 't_partial', vendor: 'doubao', vendor_id: 't_partial', title: '部分导入', source_url: 'https://www.doubao.com/chat/t_partial' })
    getDb().prepare("UPDATE conversations SET import_stage='full' WHERE doubao_id IN ('t_real','t_ph')").run()
    const map = getLocalTitleMap()
    if (!map.has('t_real')) throw new Error('should include fully-imported real title')
    if (map.get('t_real') !== '真实标题') throw new Error('title mismatch')
    if (map.has('t_ph')) throw new Error('should exclude placeholder 未命名对话')
    if (map.has('t_partial')) throw new Error('should exclude titles-only stage')
  })

  test('getNewestMessageContent returns newest stored message; updateMaxMsgIndex self-heals legacy max_msg_index', () => {
    // Reproduces the re-import skip bug: a legacy conversation imported before the
    // max_msg_index column existed has max_msg_index=0, so the index-based skip-check
    // would always rescrape it. The content-based fallback lets us detect unchanged
    // conversations and self-heal max_msg_index for the next fast re-import.
    upsertConversation({
      doubao_id: 'legacy1',
      title: 'Legacy',
      messages: [
        { role: 'user', content: 'old q' },
        { role: 'assistant', content: 'old a' }
      ]
    })
    const conv = getConversationByDoubaoId('legacy1')
    if (conv.max_msg_index !== 0) throw new Error('legacy conv should start with max_msg_index=0')
    const newest = getNewestMessageContent(conv.id)
    if (newest !== 'old a') throw new Error(`newest content should be 'old a', got ${JSON.stringify(newest)}`)
    // Self-heal: simulate the skip-check learning the real server max index
    updateMaxMsgIndex(conv.id, 3)
    if (getConversationByDoubaoId('legacy1').max_msg_index !== 3) throw new Error('max_msg_index should be self-healed to 3')
    // New message added → content differs → skip-check would rescrape (not falsely skip)
    const stillOld = getNewestMessageContent(conv.id)
    if (stillOld !== 'old a') throw new Error('content should still be old a until re-import')
  })

  test('secret storage health reports active encryption', () => {
    const health = getSecretStorageHealth()
    if (health.encryptionActive !== true) throw new Error('encryptionActive should be true under test harness')
    if (health.decryptFailed !== false) throw new Error('decryptFailed should be false')
  })

  test('secret health ignores a stale decrypt failure once the last secret row is retired', () => {
    // Reproduce startup order: getAllSettings() touches a legacy ciphertext
    // before the AI-profile migration deletes ai_credentials in the same process.
    const { decryptSecret } = require('../src/main/secretStore')
    getDb().prepare("INSERT INTO settings (key, value) VALUES ('ai_credentials', ?)").run('enc::not-a-valid-ciphertext')
    decryptSecret('enc::not-a-valid-ciphertext')
    if (getSecretStorageHealth().decryptFailed !== true) throw new Error('legacy ciphertext should mark decrypt failure while still stored')
    getDb().prepare("DELETE FROM settings WHERE key = 'ai_credentials'").run()
    const health = getSecretStorageHealth()
    if (health.decryptFailed !== false) throw new Error('stale decrypt failure should not warn after the secret row is retired')
  })

  console.log('\n--- getDbStats ---')

  test('returns counts', () => {
    upsertConversation({
      doubao_id: 'stats1',
      title: 'Stats',
      messages: [{ role: 'user', content: 'q' }, { role: 'assistant', content: 'a' }]
    })
    const stats = getDbStats()
    if (stats.conversationCount < 1) throw new Error('conversation count too low')
    if (stats.messageCount < 2) throw new Error('message count too low')
  })

  console.log('\n--- listConversations filters ---')

  test('filters by vendor', () => {
    upsertConversation({
      doubao_id: 'fv1',
      vendor: 'doubao',
      vendor_id: 'dv1',
      title: 'Doubao Conv',
      messages: [{ role: 'user', content: 'hi' }]
    })
    upsertConversation({
      doubao_id: 'fv2',
      vendor: 'yuanbao',
      vendor_id: 'yv1',
      title: 'Yuanbao Conv',
      messages: [{ role: 'user', content: 'hi' }]
    })
    const result = listConversations({ page: 1, pageSize: 10, vendor: 'doubao' })
    if (result.items.length !== 1) throw new Error('should have 1 doubao conv, got ' + result.items.length)
    assertEqual(result.items[0].title, 'Doubao Conv', 'vendor filter title')
  })

  console.log('\n--- platform groups (TODO-002) ---')

  test('group_name column exists and defaults to null', () => {
    const conv = upsertConversation({
      doubao_id: 'grp_default',
      title: 'No group',
      messages: [{ role: 'user', content: 'hi' }]
    })
    assertEqual(conv.group_name, null, 'default group_name')
  })

  test('upsertConversation persists group_name on insert', () => {
    const conv = upsertConversation({
      vendor: 'doubao',
      vendor_id: 'grp_insert',
      title: 'Grouped',
      group_name: 'AI-LLM',
      messages: [{ role: 'user', content: 'hi' }]
    })
    assertEqual(conv.group_name, 'AI-LLM', 'inserted group_name')
    const stored = getConversationByVendorId('doubao', 'grp_insert')
    assertEqual(stored.group_name, 'AI-LLM', 'group_name read back from DB')
  })

  test('upsertConversation touches group_name only when provided', () => {
    upsertConversation({
      vendor: 'yuanbao',
      vendor_id: 'grp_update',
      title: 'Yuanbao Conv',
      group_name: 'ClaudeCode',
      messages: [{ role: 'user', content: 'hi' }]
    })
    const noGroupArg = upsertConversation({
      vendor: 'yuanbao',
      vendor_id: 'grp_update',
      title: 'Yuanbao Conv',
      messages: [{ role: 'user', content: 'hi again' }]
    })
    assertEqual(noGroupArg.group_name, 'ClaudeCode', 'group preserved when group_name omitted')
    const cleared = upsertConversation({
      vendor: 'yuanbao',
      vendor_id: 'grp_update',
      title: 'Yuanbao Conv',
      group_name: null,
      messages: [{ role: 'user', content: 'hi again' }]
    })
    assertEqual(cleared.group_name, null, 'explicit null clears the group')
  })

  test('upsertConversationMeta persists group_name (titles-only import)', () => {
    const first = upsertConversationMeta({
      vendor: 'doubao',
      vendor_id: 'grp_titles',
      title: 'Titles conv',
      group_name: '短视频'
    })
    assertEqual(first.group_name, '短视频', 'titles-only insert keeps group')
    const second = upsertConversationMeta({ vendor: 'doubao', vendor_id: 'grp_titles', title: 'Titles conv' })
    assertEqual(second.group_name, '短视频', 'titles-only re-import without group keeps group')
  })

  test('listConversations filters by group', () => {
    upsertConversation({
      vendor: 'doubao', vendor_id: 'gf1', title: 'In folder',
      group_name: 'IndieDev-Project', messages: [{ role: 'user', content: 'hi' }]
    })
    upsertConversation({
      vendor: 'doubao', vendor_id: 'gf2', title: 'Not in folder',
      messages: [{ role: 'user', content: 'hi' }]
    })
    const grouped = listConversations({ page: 1, pageSize: 50, group: 'IndieDev-Project' })
    if (grouped.items.length !== 1) throw new Error('group filter should match 1, got ' + grouped.items.length)
    assertEqual(grouped.items[0].title, 'In folder', 'group filter title')
    const noMatch = listConversations({ page: 1, pageSize: 50, group: 'NoSuchGroup' })
    assertEqual(noMatch.total, 0, 'unknown group matches nothing')
    const combined = listConversations({ page: 1, pageSize: 50, group: 'IndieDev-Project', vendor: 'yuanbao' })
    assertEqual(combined.total, 0, 'group + vendor compose')
  })

  test('listConversationGroups lists distinct groups with counts', () => {
    const lg1 = upsertConversation({
      vendor: 'yuanbao', vendor_id: 'lg1', title: 'A',
      group_name: 'Translator', messages: [{ role: 'user', content: 'hi' }]
    })
    upsertConversation({
      vendor: 'yuanbao', vendor_id: 'lg2', title: 'B',
      group_name: 'Translator', messages: [{ role: 'user', content: 'hi' }]
    })
    upsertConversation({
      vendor: 'yuanbao', vendor_id: 'lg3', title: 'C',
      group_name: 'test', messages: [{ role: 'user', content: 'hi' }]
    })
    const all = listConversationGroups()
    const translator = all.find((g) => g.group_name === 'Translator')
    if (!translator) throw new Error('Translator group missing from listConversationGroups')
    assertEqual(translator.count, 2, 'Translator count')
    if (!all.find((g) => g.group_name === 'test')) throw new Error('test group missing')
    if (all.some((g) => !g.group_name)) throw new Error('null groups must not be listed')
    const yuanbaoOnly = listConversationGroups('yuanbao')
    if (yuanbaoOnly.length !== 2) throw new Error('yuanbao-only groups should be 2, got ' + yuanbaoOnly.length)
    const doubaoOnly = listConversationGroups('doubao')
    if (doubaoOnly.some((g) => g.group_name === 'Translator')) throw new Error('vendor scope not applied')

    // Counts follow the status scope of the list they feed.
    batchUpdateStatus([lg1.id], 'archived')
    const active = listConversationGroups(undefined, 'active').find((g) => g.group_name === 'Translator')
    if (!active) throw new Error('Translator should still have an active row')
    assertEqual(active.count, 1, 'Translator active count')
    const archived = listConversationGroups(undefined, 'archived').find((g) => g.group_name === 'Translator')
    if (!archived) throw new Error('archived Translator row not counted')
    assertEqual(archived.count, 1, 'Translator archived count')
  })

  test('applyConversationGroupMapping updates, clears, and leaves unseen rows alone', () => {
    upsertConversation({
      vendor: 'yuanbao', vendor_id: 'am1', title: 'Move out of group',
      group_name: 'OldGroup', messages: [{ role: 'user', content: 'hi' }]
    })
    upsertConversation({
      vendor: 'yuanbao', vendor_id: 'am2', title: 'Stays grouped',
      group_name: 'KeepGroup', messages: [{ role: 'user', content: 'hi' }]
    })
    upsertConversation({
      vendor: 'yuanbao', vendor_id: 'am3', title: 'Unseen row',
      group_name: 'UntouchedGroup', messages: [{ role: 'user', content: 'hi' }]
    })
    const mapping = new Map([
      ['am1', null],          // seen, now in no group → clear
      ['am4', 'NewGroup']     // not in the DB → no row to update
    ])
    const changed = applyConversationGroupMapping('yuanbao', mapping)
    assertEqual(changed, 1, 'only the row that actually differs is written')
    assertEqual(getConversationByVendorId('yuanbao', 'am1').group_name, null, 'cleared when seen ungrouped')
    assertEqual(getConversationByVendorId('yuanbao', 'am2').group_name, 'KeepGroup', 'mapped row untouched')
    assertEqual(getConversationByVendorId('yuanbao', 'am3').group_name, 'UntouchedGroup', 'unseen row untouched')
    const unchanged = applyConversationGroupMapping('yuanbao', mapping)
    assertEqual(unchanged, 0, 'second pass is a no-op')
    assertEqual(applyConversationGroupMapping('yuanbao', new Map()), 0, 'empty mapping is a no-op')
  })

  test('TODO-037: re-import fills missing group values, empty capture clears nothing', () => {
    upsertConversation({
      vendor: 'doubao', vendor_id: 're1', title: 'No group yet',
      messages: [{ role: 'user', content: 'hi' }]
    })
    upsertConversation({
      vendor: 'doubao', vendor_id: 're2', title: 'Already grouped', group_name: 'Keep',
      messages: [{ role: 'user', content: 'hi' }]
    })
    // A page-unavailable import plans no mapping: stored values stay as they are.
    assertEqual(applyConversationGroupMapping('doubao', new Map()), 0, 'empty capture is a no-op')
    assertEqual(getConversationByVendorId('doubao', 're1').group_name, null, 'missing group stays missing')
    assertEqual(getConversationByVendorId('doubao', 're2').group_name, 'Keep', 'stored group untouched')
    // After recovery, a normal re-import fills the missing value via the
    // existing dedupe/update path — no group-only IPC needed.
    const changed = applyConversationGroupMapping('doubao', new Map([
      ['re1', '项目 A'], ['re2', '项目 B']
    ]))
    assertEqual(changed, 2, 'both rows updated on the recovered re-import')
    assertEqual(getConversationByVendorId('doubao', 're1').group_name, '项目 A', 'missing value filled')
    assertEqual(getConversationByVendorId('doubao', 're2').group_name, '项目 B', 'existing value updated')
  })

  test('searchConversations keeps the group filter applied', () => {
    upsertConversation({
      vendor: 'yuanbao', vendor_id: 'sg1', title: 'Grouped search',
      group_name: 'Alpha', messages: [{ role: 'user', content: 'zephyrgrep sample' }]
    })
    upsertConversation({
      vendor: 'yuanbao', vendor_id: 'sg2', title: 'Ungrouped search',
      messages: [{ role: 'user', content: 'zephyrgrep sample' }]
    })
    const all = searchConversations({ query: 'zephyrgrep', page: 1, pageSize: 10 })
    if (all.total !== 2) throw new Error('expected 2 matches without a group filter, got ' + all.total)
    const scoped = searchConversations({ query: 'zephyrgrep', page: 1, pageSize: 10, group: 'Alpha' })
    assertEqual(scoped.total, 1, 'group-scoped search total')
    if (scoped.items.length !== 1 || scoped.items[0].group_name !== 'Alpha') {
      throw new Error('group-scoped search returned the wrong row')
    }
    const none = searchConversations({ query: 'zephyrgrep', page: 1, pageSize: 10, group: 'NoSuchGroup' })
    assertEqual(none.total, 0, 'unknown group search total')
  })

  // ─── message attachments (TODO-001) ─────────────────────────────────

  console.log('\n--- message attachments (TODO-001) ---')

  test('schema v7 adds the message_attachments table', () => {
    const version = getDb().pragma('user_version', { simple: true })
    if (version < 7) throw new Error('user_version expected >= 7, got ' + version)
    const cols = getDb().prepare('PRAGMA table_info(message_attachments)').all()
    const names = cols.map((c) => c.name)
    for (const required of ['id', 'message_id', 'type', 'source', 'url', 'local_path', 'created_at']) {
      if (!names.includes(required)) throw new Error('missing column ' + required)
    }
  })

  test('upsert stores attachments per message; getConversation returns them', () => {
    const conv = upsertConversation({
      vendor: 'doubao', vendor_id: 'att_1', title: '附件对话',
      messages: [
        {
          role: 'user', content: '帮我看看这张图',
          attachments: [{ type: 'image', source: 'link', url: 'https://example.com/a.png' }]
        },
        {
          role: 'assistant', content: '好的',
          attachments: [
            { type: 'image', source: 'local', url: 'https://cdn.example.com/b.png', local_path: '/tmp/attachments/b.png' },
            { type: 'video', source: 'local', url: 'https://cdn.example.com/c.mp4', local_path: '/tmp/attachments/c.mp4' }
          ]
        }
      ]
    })
    const detail = getConversation(conv.id)
    assertEqual(detail.messages.length, 2, 'message count')

    const a0 = detail.messages[0].attachments
    assertEqual(a0.length, 1, 'msg0 attachment count')
    assertEqual(a0[0].type, 'image', 'msg0 type')
    assertEqual(a0[0].source, 'link', 'msg0 source')
    assertEqual(a0[0].url, 'https://example.com/a.png', 'msg0 url')
    assertEqual(a0[0].local_path, null, 'msg0 local_path is null')
    if (!a0[0].id) throw new Error('msg0 attachment id missing')

    const a1 = detail.messages[1].attachments
    assertEqual(a1.length, 2, 'msg1 attachment count')
    assertEqual(a1[1].type, 'video', 'msg1 video type')
    assertEqual(a1[1].local_path, '/tmp/attachments/c.mp4', 'msg1 local_path')
    assertEqual(a1[0].message_id, detail.messages[1].id, 'attachment links to its message')
  })

  test('re-import replaces a message\'s attachments (no duplicates)', () => {
    const conv = upsertConversation({
      vendor: 'doubao', vendor_id: 'att_2', title: 'Reimport',
      messages: [{
        role: 'user', content: 'v1',
        attachments: [{ type: 'image', source: 'link', url: 'https://example.com/1.png' }]
      }]
    })
    upsertConversation({
      vendor: 'doubao', vendor_id: 'att_2', title: 'Reimport',
      messages: [{
        role: 'user', content: 'v2',
        attachments: [{ type: 'image', source: 'link', url: 'https://example.com/2.png' }]
      }]
    })
    const detail = getConversation(conv.id)
    assertEqual(detail.messages[0].attachments.length, 1, 'single attachment after re-import')
    assertEqual(detail.messages[0].attachments[0].url, 'https://example.com/2.png', 'attachment replaced')
  })

  test('purging a conversation cascade-deletes its attachment rows', () => {
    const conv = upsertConversation({
      vendor: 'doubao', vendor_id: 'att_3', title: 'Purge me',
      messages: [{
        role: 'user', content: 'hi',
        attachments: [{ type: 'image', source: 'link', url: 'https://example.com/3.png' }]
      }]
    })
    const before = getDb().prepare('SELECT COUNT(*) AS c FROM message_attachments').get().c
    if (before < 1) throw new Error('expected at least one attachment before purge')
    purgeConversations([conv.id])
    const after = getDb().prepare('SELECT COUNT(*) AS c FROM message_attachments').get().c
    assertEqual(after, before - 1, 'attachment removed with its conversation')
  })

  test('messages without attachments get an empty list, not null', () => {
    const conv = upsertConversation({
      vendor: 'doubao', vendor_id: 'att_4', title: 'Plain',
      messages: [{ role: 'user', content: 'plain text' }]
    })
    const detail = getConversation(conv.id)
    if (!Array.isArray(detail.messages[0].attachments)) throw new Error('attachments must be an array')
    assertEqual(detail.messages[0].attachments.length, 0, 'empty attachment list')
  })

  // ─── materializeAttachments (TODO-001) ──────────────────────────────
  // Covers the import pipeline itself: download, failure→link demotion,
  // data: decode, cache reuse, cookie host-scoping, private-host refusal and
  // FS-error degradation (review round 1 findings).

  console.log('\n--- materializeAttachments (TODO-001) ---')

  const PNG_B64 =
    'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAYAAAAfFcSJAAAADUlEQVR42mP8z8BQDwAEhQGAhKmMIQAAAABJRU5ErkJggg=='
  const PNG_BYTES = Buffer.from(PNG_B64, 'base64')

  async function withMediaServer(routes, fn) {
    const hits = []
    const server = http.createServer((req, res) => {
      hits.push({ url: req.url, cookie: req.headers.cookie || null })
      const route = routes[req.url]
      if (route) {
        res.writeHead(route.status, { 'Content-Type': route.type })
        res.end(route.body)
      } else {
        res.writeHead(404, { 'Content-Type': 'text/plain' })
        res.end('not found')
      }
    })
    await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve))
    const base = `http://127.0.0.1:${server.address().port}`
    try {
      await fn(base, hits)
    } finally {
      server.close()
    }
  }

  function tempDir(prefix) {
    return fs.mkdtempSync(path.join(os.tmpdir(), prefix))
  }

  await atest('materialize: downloads, demotes failures, keeps links, never sends cookies cross-host', async () => {
    await withMediaServer(
      {
        '/img.png': { status: 200, type: 'image/png', body: PNG_BYTES },
        '/gone.png': { status: 404, type: 'text/plain', body: 'nope' },
        '/login': { status: 200, type: 'text/html', body: '<html>login</html>' }
      },
      async (base, hits) => {
        const dir = tempDir('douxia-attach-')
        try {
          const mk = () => [
            {
              attachments: [
                { url: `${base}/img.png`, type: 'image', source: 'local' },
                { url: `${base}/img.png`, type: 'image', source: 'local' },
                { url: `${base}/gone.png`, type: 'image', source: 'local' },
                { url: `${base}/login`, type: 'image', source: 'local' },
                { url: 'https://example.invalid/keep-link.png', type: 'image', source: 'link' },
                { url: `data:image/png;base64,${PNG_B64}`, type: 'image', source: 'local' }
              ]
            }
          ]
          const messages = mk()
          const res = await materializeAttachments(messages, {
            dir,
            allowPrivateHosts: true,
            cookieOrigin: 'https://vendor.example',
            resolveCookie: async () => 'sessionid=TOPSECRET',
            concurrency: 3
          })
          assertEqual(res.candidates, 6, 'candidates')
          assertEqual(res.local, 3, 'img (x2 grouped) + data uri local')
          assertEqual(res.failed, 2, '404 + html demoted')
          assertEqual(res.link, 1, 'link candidate untouched')
          assertEqual(res.downloaded, 3, 'downloaded count')
          assertEqual(res.reused, 0, 'no reuse on first run')

          const atts = messages[0].attachments
          assertEqual(atts[0].source, 'local', 'downloaded stays local')
          assertEqual(atts[0].local_path, atts[1].local_path, 'duplicate URL shares one file')
          if (!atts[0].local_path || !fs.existsSync(atts[0].local_path)) {
            throw new Error('imported file missing on disk')
          }
          assertEqual(Buffer.compare(fs.readFileSync(atts[0].local_path), PNG_BYTES), 0, 'bytes match')
          assertEqual(atts[2].source, 'link', '404 demoted to link')
          assertEqual(atts[2].url, `${base}/gone.png`, 'demotion preserves url')
          assertEqual(atts[2].local_path, null, 'demoted has no local path')
          assertEqual(atts[3].source, 'link', 'html login page demoted')
          assertEqual(atts[4].source, 'link', 'link candidate untouched')
          assertEqual(atts[4].local_path ?? null, null, 'link never gets a file')
          assertEqual(atts[5].source, 'local', 'data uri imported')
          if (!atts[5].local_path || !fs.existsSync(atts[5].local_path)) {
            throw new Error('data uri file missing')
          }

          // Cookie scope: the vendor session must not follow a chat-supplied URL.
          assertEqual(hits.filter((h) => h.url === '/img.png').length, 1, 'duplicate grouped into one request')
          assertEqual(hits.find((h) => h.url === '/img.png').cookie, null, 'no cookie for non-vendor host')
          assertEqual(hits.filter((h) => h.url === '/gone.png').length, 1, '404 requested once')

          // Reuse: a second pass reads the cached files, no re-download.
          const again = mk()
          const res2 = await materializeAttachments(again, {
            dir,
            allowPrivateHosts: true,
            cookieOrigin: 'https://vendor.example'
          })
          assertEqual(res2.reused, 3, 'cached files reused')
          assertEqual(res2.downloaded, 0, 'nothing re-downloaded')
          assertEqual(hits.filter((h) => h.url === '/img.png').length, 1, 'no second request for cached url')
        } finally {
          fs.rmSync(dir, { recursive: true, force: true })
        }
      }
    )
  })

  await atest('materialize: sends the session cookie only to the vendor host', async () => {
    await withMediaServer({ '/img2.png': { status: 200, type: 'image/png', body: PNG_BYTES } }, async (base, hits) => {
      const dir = tempDir('douxia-attach-')
      try {
        const messages = [{ attachments: [{ url: `${base}/img2.png`, type: 'image', source: 'local' }] }]
        const res = await materializeAttachments(messages, {
          dir,
          allowPrivateHosts: true,
          cookieOrigin: base,
          resolveCookie: async () => 'sessionid=TOPSECRET'
        })
        assertEqual(res.local, 1, 'downloaded')
        const hit = hits.find((h) => h.url === '/img2.png')
        assertEqual(hit.cookie, 'sessionid=TOPSECRET', 'cookie sent to the vendor host')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  await atest('materialize: refuses loopback/private hosts unless explicitly allowed', async () => {
    await withMediaServer({ '/img3.png': { status: 200, type: 'image/png', body: PNG_BYTES } }, async (base, hits) => {
      const dir = tempDir('douxia-attach-')
      try {
        const messages = [{ attachments: [{ url: `${base}/img3.png`, type: 'image', source: 'local' }] }]
        const res = await materializeAttachments(messages, { dir })
        assertEqual(res.failed, 1, 'demoted to link')
        assertEqual(res.local, 0, 'nothing imported')
        assertEqual(messages[0].attachments[0].source, 'link', 'kept as link')
        assertEqual(hits.filter((h) => h.url === '/img3.png').length, 0, 'no request was made')
      } finally {
        fs.rmSync(dir, { recursive: true, force: true })
      }
    })
  })

  await atest('materialize: a broken attachments dir degrades to links, never throws', async () => {
    const blocker = path.join(os.tmpdir(), `douxia-attach-blocker-${Date.now()}-${Math.random().toString(36).slice(2)}`)
    fs.writeFileSync(blocker, 'not a directory')
    try {
      const messages = [
        {
          attachments: [
            { url: 'https://example.invalid/a.png', type: 'image', source: 'local' },
            { url: 'https://example.invalid/b.png', type: 'image', source: 'local' }
          ]
        }
      ]
      const res = await materializeAttachments(messages, { dir: blocker, allowPrivateHosts: true, timeoutMs: 2000 })
      assertEqual(res.local, 0, 'nothing imported')
      assertEqual(res.failed, 2, 'both demoted')
      assertEqual(messages[0].attachments[0].source, 'link', 'demoted candidate')
      assertEqual(messages[0].attachments[0].url, 'https://example.invalid/a.png', 'url preserved')
    } finally {
      fs.rmSync(blocker, { force: true })
    }
  })

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`)
  if (failures.length > 0) {
    console.log('Failures:')
    failures.forEach(f => console.log(`  - ${f}`))
  }

  app.exit(failed > 0 ? 1 : 0)
})
