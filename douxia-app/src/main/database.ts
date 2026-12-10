import Database from 'better-sqlite3'
import { v4 as uuidv4 } from 'uuid'
import { isSecretKey, encryptSecret, decryptSecret, getSecretStorageStatus } from './secretStore'
import { dbPath as defaultDbPath } from './paths'
import { resolveImportTitle } from '../shared/doubao-import'

// db instance stored in globalThis to prevent Rollup module-variable splitting
function db(): Database.Database { return (globalThis as any).__douxia_db }

// ─── Initialization ───────────────────────────────────

/**
 * Initialize database at the given path, or at the default Electron userData path.
 * Passing a custom dbPath makes this function testable without Electron.
 */
export function initDatabase(dbPath?: string): void {
  let resolvedPath: string
  if (dbPath) {
    resolvedPath = dbPath
  } else {
    // Contract §12: path resolved via the centralized paths module (platform conventions).
    resolvedPath = defaultDbPath()
  }
  const _db = new Database(resolvedPath)
  _db.pragma('journal_mode = WAL')
  _db.pragma('foreign_keys = ON')
  ;(globalThis as any).__douxia_db = _db
  runMigrations()
  applySettingMigrations()
}

export function closeDatabase(): void {
  if (db()) db().close()
}

export function getDb(): Database.Database {
  return db()
}

/** Design §5 DDL for the knowledge-note history table (migration v8). */
const GENERATED_NOTES_DDL = `
  CREATE TABLE IF NOT EXISTS generated_notes (
    id INTEGER PRIMARY KEY AUTOINCREMENT,
    title TEXT NOT NULL,
    format TEXT NOT NULL CHECK(format IN ('brief','single','folder')),
    repo_url TEXT,
    local_folder TEXT NOT NULL,
    rel_paths TEXT NOT NULL,
    source_conversation_ids TEXT NOT NULL,
    content_hash TEXT,
    created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
  );
  CREATE INDEX IF NOT EXISTS idx_gennotes_created ON generated_notes(created_at);
`

function runMigrations(): void {
  const version = db().pragma('user_version', { simple: true }) as number

  if (version < 1) {
    db().exec(`
      CREATE TABLE IF NOT EXISTS conversations (
        id TEXT PRIMARY KEY,
        doubao_id TEXT UNIQUE,
        title TEXT NOT NULL DEFAULT '',
        source_url TEXT,
        status TEXT NOT NULL DEFAULT 'active'
          CHECK(status IN ('active','expired','pending','archived','deleted')),
        summary TEXT,
        quality_score REAL,
        message_count INTEGER NOT NULL DEFAULT 0,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        deleted_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_conversations_status ON conversations(status);
      CREATE INDEX IF NOT EXISTS idx_conversations_created_at ON conversations(created_at);
      CREATE INDEX IF NOT EXISTS idx_conversations_doubao_id ON conversations(doubao_id);

      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('user','assistant')),
        content TEXT NOT NULL,
        seq_order INTEGER NOT NULL,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_messages_conversation_id ON messages(conversation_id);
      CREATE INDEX IF NOT EXISTS idx_messages_seq_order ON messages(conversation_id, seq_order);

      CREATE TABLE IF NOT EXISTS tags (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        name TEXT NOT NULL UNIQUE,
        color TEXT DEFAULT '#409EFF',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );

      CREATE TABLE IF NOT EXISTS conversation_tags (
        conversation_id TEXT NOT NULL REFERENCES conversations(id) ON DELETE CASCADE,
        tag_id INTEGER NOT NULL REFERENCES tags(id) ON DELETE CASCADE,
        PRIMARY KEY (conversation_id, tag_id)
      );
      CREATE INDEX IF NOT EXISTS idx_ct_tag_id ON conversation_tags(tag_id);

      CREATE TABLE IF NOT EXISTS knowledge_cards (
        id INTEGER PRIMARY KEY AUTOINCREMENT,
        title TEXT NOT NULL,
        content TEXT NOT NULL,
        source_conversation_ids TEXT NOT NULL DEFAULT '[]',
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime')),
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );

      CREATE TABLE IF NOT EXISTS settings (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );

      CREATE VIRTUAL TABLE IF NOT EXISTS messages_fts USING fts5(
        content,
        content='messages',
        content_rowid='rowid'
      );

      CREATE TRIGGER IF NOT EXISTS messages_ai AFTER INSERT ON messages BEGIN
        INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
      END;

      CREATE TRIGGER IF NOT EXISTS messages_ad AFTER DELETE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
      END;

      CREATE TRIGGER IF NOT EXISTS messages_au AFTER UPDATE ON messages BEGIN
        INSERT INTO messages_fts(messages_fts, rowid, content) VALUES('delete', old.rowid, old.content);
        INSERT INTO messages_fts(rowid, content) VALUES (new.rowid, new.content);
      END;
    `)
    db().pragma('user_version = 1')
  }

  if (version < 2) {
    // Migration v2: Add vendor + vendor_id columns for multi-platform support
    db().exec(`
      ALTER TABLE conversations ADD COLUMN vendor TEXT NOT NULL DEFAULT 'doubao';
      ALTER TABLE conversations ADD COLUMN vendor_id TEXT;
    `)
    // Backfill vendor_id from existing doubao_id
    db().exec(`UPDATE conversations SET vendor_id = doubao_id WHERE doubao_id IS NOT NULL`)
    // Create new indexes
    db().exec(`
      CREATE UNIQUE INDEX IF NOT EXISTS idx_conversations_vendor_id ON conversations(vendor, vendor_id);
      CREATE INDEX IF NOT EXISTS idx_conversations_vendor ON conversations(vendor);
    `)
    db().pragma('user_version = 2')
  }

  if (version < 3) {
    // Migration v3: Add max_msg_index to track the highest message index from API
    // Used for skip-check optimization: compare index-to-index instead of count
    // because Doubao's index_in_conv has gaps (system msgs, deleted msgs, etc.)
    db().exec(`
      ALTER TABLE conversations ADD COLUMN max_msg_index INTEGER NOT NULL DEFAULT 0;
    `)
    db().pragma('user_version = 3')
  }

  if (version < 4) {
    // Migration v4: Add prompt_templates table for editable AI system prompts
    db().exec(`
      CREATE TABLE IF NOT EXISTS prompt_templates (
        key TEXT PRIMARY KEY,
        prompt TEXT NOT NULL,
        updated_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
    `)

    // Insert default prompts (using INSERT OR IGNORE so user edits are preserved on upgrade)
    const defaults: Record<string, string> = {
      classify: '你是一个对话分类助手。根据对话的标题和内容预览，为每条对话推荐1-3个分类标签。\n返回JSON数组格式：[{"id": "xxx", "tags": ["标签1", "标签2"]}]\n只返回JSON，不要其他文字。',
      summarize: '你是一个摘要生成助手。根据对话内容生成一段简短的中文摘要（50-100字），概括对话的主题和关键结论。只返回摘要文字。',
      cleanup: '你是一个对话清理顾问。分析对话列表，推荐可以清理的低价值对话。\n评估标准：消息数极少（1-2条）、时间久远的时事类问题、测试性质的对话。\n返回JSON数组：[{"id": "xxx", "reason": "推荐清理理由", "score": 0.8}]\nscore 0-1表示清理建议的置信度。只返回JSON。',
      extract_knowledge: '你是一个知识提炼助手。从多个相关对话中提炼出一篇结构化的Markdown笔记。\n要求：\n1. 生成一个合适的标题\n2. 内容包含：概述、关键知识点、实用建议、注意事项\n3. 使用Markdown格式，包含标题、列表、代码块等\n4. 去除重复内容，保留精华\n返回格式：第一行是标题（不含#），后面是Markdown正文。',
      cluster: '你是一个对话聚类助手。根据对话标题和预览内容，将对话按主题聚类分组。\n每个主题用一个简短名称（2-6个字）描述。\n返回JSON数组格式：[{"topic": "主题名称", "ids": ["id1", "id2"]}]\n一条对话只能归入一个主题，主题数量控制在3-10个之间。只返回JSON。'
    }
    const insertStmt = db().prepare('INSERT OR IGNORE INTO prompt_templates (key, prompt) VALUES (?, ?)')
    for (const [key, prompt] of Object.entries(defaults)) {
      insertStmt.run(key, prompt)
    }

    db().pragma('user_version = 4')
  }

  if (version < 5) {
    // Migration v5: Add import_stage column for two-stage import
    // import_stage: 'titles' = only title imported, 'full' = title + messages imported
    db().exec(`
      ALTER TABLE conversations ADD COLUMN import_stage TEXT NOT NULL DEFAULT 'full';
    `)
    db().pragma('user_version = 5')
  }

  if (version < 6) {
    // Migration v6: Persist the platform-side group the conversation belongs to
    // (Doubao「项目」 folder / Yuanbao "Group"), captured during import.
    // group_name stores the platform's ORIGINAL group name — no translation.
    db().exec(`
      ALTER TABLE conversations ADD COLUMN group_name TEXT;
      CREATE INDEX IF NOT EXISTS idx_conversations_group_name ON conversations(group_name);
    `)
    db().pragma('user_version = 6')
  }

  if (version < 7) {
    // Migration v7: message attachments (TODO-001) — images/videos carried by a
    // message, either imported locally (source='local', bytes on disk) or kept
    // as a link only (source='link', rendered from the URL, never downloaded).
    // ON DELETE CASCADE: purging a conversation removes its messages, which in
    // turn removes their attachment rows. Local files stay on disk — they are
    // content-addressed (URL hash) and reused by the next import; removing
    // orphaned files is a separate follow-up, never a DB concern.
    db().exec(`
      CREATE TABLE IF NOT EXISTS message_attachments (
        id TEXT PRIMARY KEY,
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        type TEXT NOT NULL CHECK(type IN ('image','video')),
        source TEXT NOT NULL CHECK(source IN ('link','local')),
        url TEXT,
        local_path TEXT,
        created_at TEXT NOT NULL DEFAULT (datetime('now','localtime'))
      );
      CREATE INDEX IF NOT EXISTS idx_message_attachments_message_id
        ON message_attachments(message_id);
    `)
    db().pragma('user_version = 7')
  }

  // TODO-006 §7: reconcile BEFORE the version gate — a dev database can sit at
  // `user_version < 8` while already carrying the pre-release `generated_notes`
  // draft (extra columns topic_slug/last_git_commit/updated_at), and there
  // `CREATE TABLE IF NOT EXISTS` silently keeps the old schema instead of
  // rebuilding it, so the 7-column INSERT in `createGeneratedNote` fails.
  // The real design schema has no `topic_slug`, so this is a no-op for every
  // released database; only the never-shipped draft is recreated — and its rows
  // (dev-only history of a schema that never shipped) go with it.
  const noteCols = db().prepare('PRAGMA table_info(generated_notes)').all() as { name: string }[]
  if (noteCols.some((c) => c.name === 'topic_slug')) {
    db().exec(`DROP TABLE generated_notes;\n${GENERATED_NOTES_DDL}`)
  }

  if (version < 8) {
    // Migration v8: knowledge-note generation history (design §5). One row per
    // `notes:generate` run — the .md files stay on disk, this table only indexes
    // them so the history view / `douxia notes list` can find them again.
    // rel_paths / source_conversation_ids are JSON string arrays.
    db().exec(GENERATED_NOTES_DDL)
    db().pragma('user_version = 8')
  }

  if (version < 9) {
    // Migration v9 (TODO-030): rebuild the full-text index with trigram
    // tokenization. FTS5's default tokenizer keeps a space-free Chinese
    // sentence as a single token, so a substring query can never match it.
    // Trigram keeps search indexed and snippet-aware on large databases and
    // also improves mixed Latin/CJK queries, with no new runtime dependency.
    // Drop the triggers first so they can never write to a table being replaced.
    db().exec(`
      DROP TRIGGER IF EXISTS messages_ai;
      DROP TRIGGER IF EXISTS messages_ad;
      DROP TRIGGER IF EXISTS messages_au;
      DROP TABLE IF EXISTS messages_fts;

      CREATE VIRTUAL TABLE messages_fts USING fts5(
        content,
        content='messages',
        content_rowid='rowid',
        tokenize='trigram'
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

      INSERT INTO messages_fts(rowid, content)
        SELECT rowid, content FROM messages;
    `)
    db().pragma('user_version = 9')
  }
}

// ─── Cleanup ──────────────────────────────────────────

export function runCleanup(): void {
  db().prepare(`
    DELETE FROM conversations
    WHERE status = 'deleted'
      AND deleted_at IS NOT NULL
      AND datetime(deleted_at, '+30 days') < datetime('now','localtime')
  `).run()
}

// ─── Types ────────────────────────────────────────────

export interface Conversation {
  id: string
  doubao_id: string | null
  vendor: string
  vendor_id: string | null
  title: string
  source_url: string | null
  status: string
  summary: string | null
  quality_score: number | null
  message_count: number
  max_msg_index: number
  import_stage: string
  group_name: string | null
  created_at: string
  updated_at: string
  deleted_at: string | null
  tags?: Tag[]
}

export interface Message {
  id: string
  conversation_id: string
  role: 'user' | 'assistant'
  content: string
  seq_order: number
  created_at: string
  attachments?: MessageAttachment[]
}

/** One image/video attachment of a message (TODO-001). */
export interface MessageAttachment {
  id: string
  message_id: string
  type: 'image' | 'video'
  /** 'local' = bytes imported under attachmentsDir(); 'link' = URL only. */
  source: 'link' | 'local'
  url: string | null
  local_path: string | null
  created_at: string
}

/** Attachment as supplied by a capture/import path before it is persisted. */
export interface AttachmentInput {
  type: 'image' | 'video'
  source: 'link' | 'local'
  url?: string | null
  local_path?: string | null
}

export interface Tag {
  id: number
  name: string
  color: string
  created_at: string
  conversation_count?: number
}

export interface KnowledgeCard {
  id: number
  title: string
  content: string
  source_conversation_ids: string
  created_at: string
  updated_at: string
}

export interface PromptTemplate {
  key: string
  prompt: string
  updated_at: string
}

export interface PaginatedResult<T> {
  items: T[]
  total: number
}

// ─── Conversation Queries ─────────────────────────────

export function listConversations(params: {
  page: number
  pageSize: number
  status?: string
  vendor?: string
  group?: string
  tagIds?: number[]
  keyword?: string
  dateFrom?: string
  dateTo?: string
}): PaginatedResult<Conversation> {
  const { page, pageSize, status, vendor, group, tagIds, keyword, dateFrom, dateTo } = params
  const conditions: string[] = []
  const bindings: any[] = []

  if (status) {
    conditions.push('c.status = ?')
    bindings.push(status)
  } else {
    conditions.push("c.status != 'deleted'")
  }

  if (vendor) {
    conditions.push('c.vendor = ?')
    bindings.push(vendor)
  }

  if (group) {
    conditions.push('c.group_name = ?')
    bindings.push(group)
  }

  if (dateFrom) {
    conditions.push('c.created_at >= ?')
    bindings.push(dateFrom)
  }
  if (dateTo) {
    conditions.push('c.created_at <= ?')
    bindings.push(dateTo)
  }

  let joinClause = ''
  if (tagIds && tagIds.length > 0) {
    joinClause = 'JOIN conversation_tags ct ON c.id = ct.conversation_id'
    conditions.push(`ct.tag_id IN (${tagIds.map(() => '?').join(',')})`)
    bindings.push(...tagIds)
  }

  if (keyword) {
    // Use FTS5 for keyword search
    conditions.push(`c.id IN (
      SELECT m.conversation_id FROM messages m
      JOIN messages_fts ON messages_fts.rowid = m.rowid
      WHERE messages_fts MATCH ?
    )`)
    bindings.push(keyword)
  }

  const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : ''
  const offset = (page - 1) * pageSize

  const countSql = `SELECT COUNT(DISTINCT c.id) as total FROM conversations c ${joinClause} ${where}`
  const total = (db().prepare(countSql).get(...bindings) as any).total

  const dataSql = `
    SELECT DISTINCT c.* FROM conversations c ${joinClause} ${where}
    ORDER BY c.updated_at DESC, c.created_at DESC
    LIMIT ? OFFSET ?
  `
  const items = db().prepare(dataSql).all(...bindings, pageSize, offset) as Conversation[]

  // Attach tags to each conversation
  const tagStmt = db().prepare(`
    SELECT t.* FROM tags t
    JOIN conversation_tags ct ON t.id = ct.tag_id
    WHERE ct.conversation_id = ?
  `)
  for (const conv of items) {
    conv.tags = tagStmt.all(conv.id) as Tag[]
  }

  return { items, total }
}

/**
 * Distinct platform group names present in the DB, with conversation counts —
 * drives the "按分组筛选" dropdown. Empty when no conversation carries a group.
 */
export function listConversationGroups(vendor?: string, status?: string): { group_name: string; count: number }[] {
  const conditions = ["group_name IS NOT NULL", "group_name != ''"]
  const bindings: any[] = []
  // The dropdown sits next to a status-filtered list, so count the same rows
  // that list would show — otherwise "Foo (3)" can select into an empty page.
  if (status) {
    conditions.push('status = ?')
    bindings.push(status)
  } else {
    conditions.push("status != 'deleted'")
  }
  if (vendor) {
    conditions.push('vendor = ?')
    bindings.push(vendor)
  }
  const sql = `
    SELECT group_name, COUNT(*) as count FROM conversations
    WHERE ${conditions.join(' AND ')}
    GROUP BY group_name
    ORDER BY group_name
  `
  return db().prepare(sql).all(...bindings) as { group_name: string; count: number }[]
}

/**
 * Persist the group mapping captured during one import pass.
 *
 * `mapping` is keyed by vendor_id; a value of `null` CLEARS the stored group
 * (the conversation was seen in the platform sidebar but is in no group), while
 * an entry that is absent from the map leaves the stored group untouched (the
 * conversation was not visible this pass — never destroy data we did not see).
 * Rows that already match are not rewritten, so `updated_at` (the list sort key)
 * is never bumped by a group sync.
 *
 * Returns the number of rows actually changed.
 */
export function applyConversationGroupMapping(
  vendor: string,
  mapping: Map<string, string | null>
): number {
  if (mapping.size === 0) return 0
  const select = db().prepare(
    'SELECT id, group_name FROM conversations WHERE vendor = ? AND vendor_id = ?'
  )
  const update = db().prepare('UPDATE conversations SET group_name = ? WHERE id = ?')
  let changed = 0
  const txn = db().transaction(() => {
    for (const [vendorId, groupName] of mapping) {
      if (!vendorId) continue
      const row = select.get(vendor, vendorId) as { id: string; group_name: string | null } | undefined
      if (!row) continue
      if ((row.group_name ?? null) === (groupName ?? null)) continue
      update.run(groupName ?? null, row.id)
      changed++
    }
  })
  txn()
  return changed
}

export function getConversation(id: string): (Conversation & { messages: Message[] }) | null {
  const conv = db().prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Conversation | undefined
  if (!conv) return null

  const messages = db().prepare(
    'SELECT * FROM messages WHERE conversation_id = ? ORDER BY seq_order'
  ).all(id) as Message[]

  const tags = db().prepare(`
    SELECT t.* FROM tags t
    JOIN conversation_tags ct ON t.id = ct.tag_id
    WHERE ct.conversation_id = ?
  `).all(id) as Tag[]

  // Attach image/video attachments (TODO-001) so the detail view can render
  // them inline — one extra query, grouped by message in memory.
  const attachments = listAttachmentsByConversation(id)
  for (const msg of messages) {
    msg.attachments = attachments.get(msg.id) || []
  }

  return { ...conv, messages, tags }
}

// ─── Message Attachments (TODO-001) ──────────────────

/**
 * Attachment rows of every message in a conversation, grouped by message id
 * (insertion order preserved per message).
 */
export function listAttachmentsByConversation(conversationId: string): Map<string, MessageAttachment[]> {
  const rows = db().prepare(`
    SELECT a.* FROM message_attachments a
    JOIN messages m ON m.id = a.message_id
    WHERE m.conversation_id = ?
    ORDER BY a.rowid
  `).all(conversationId) as MessageAttachment[]
  const grouped = new Map<string, MessageAttachment[]>()
  for (const row of rows) {
    const list = grouped.get(row.message_id)
    if (list) list.push(row)
    else grouped.set(row.message_id, [row])
  }
  return grouped
}

/** Persist the attachments of one message. Called inside the upsert transaction. */
function insertMessageAttachments(messageId: string, attachments: AttachmentInput[]): void {
  const stmt = db().prepare(`
    INSERT INTO message_attachments (id, message_id, type, source, url, local_path)
    VALUES (?, ?, ?, ?, ?, ?)
  `)
  for (const a of attachments) {
    stmt.run(uuidv4(), messageId, a.type, a.source, a.url ?? null, a.local_path ?? null)
  }
}

export function searchConversations(params: {
  query: string
  page: number
  pageSize: number
  group?: string
}): PaginatedResult<Conversation & { matchSnippet?: string }> {
  const { query, page, pageSize, group } = params
  const offset = (page - 1) * pageSize
  // Keep the selected platform group applied while searching — otherwise the
  // filter silently widens the moment a keyword is typed.
  const groupCond = group ? ' AND c.group_name = ?' : ''
  const groupBind = group ? [group] : []

  const countSql = `
    SELECT COUNT(DISTINCT m.conversation_id) as total
    FROM messages m
    JOIN conversations c ON c.id = m.conversation_id
    JOIN messages_fts ON messages_fts.rowid = m.rowid
    WHERE messages_fts MATCH ?
      AND c.status != 'deleted'${groupCond}
  `
  const total = (db().prepare(countSql).get(query, ...groupBind) as any).total

  const dataSql = `
    SELECT DISTINCT c.*, snippet(messages_fts, 0, '<mark>', '</mark>', '...', 32) as matchSnippet
    FROM conversations c
    JOIN messages m ON c.id = m.conversation_id
    JOIN messages_fts ON messages_fts.rowid = m.rowid
    WHERE messages_fts MATCH ?
      AND c.status != 'deleted'${groupCond}
    ORDER BY c.updated_at DESC, c.created_at DESC
    LIMIT ? OFFSET ?
  `
  const items = db()
    .prepare(dataSql)
    .all(query, ...groupBind, pageSize, offset) as (Conversation & { matchSnippet?: string })[]

  return { items, total }
}

// ─── Conversation Mutations ───────────────────────────

/**
 * Quick lookup by doubao_id — used by import to check if already exists.
 * @deprecated Use getConversationByVendorId instead
 */
export function getConversationByDoubaoId(doubaoId: string): Conversation | undefined {
  return db().prepare('SELECT * FROM conversations WHERE doubao_id = ?').get(doubaoId) as Conversation | undefined
}

/**
 * Quick lookup by vendor + vendor_id — used by import to check if already exists.
 */
export function getConversationByVendorId(vendor: string, vendorId: string): Conversation | undefined {
  return db().prepare('SELECT * FROM conversations WHERE vendor = ? AND vendor_id = ?').get(vendor, vendorId) as Conversation | undefined
}

/**
 * Check if a conversation has corrupt message roles (all messages have the same role).
 * This indicates bad scraping data that should be re-imported.
 */
export function hasCorruptRoles(conversationId: string): boolean {
  try {
    const roles = db().prepare('SELECT DISTINCT role FROM messages WHERE conversation_id = ?').all(conversationId) as { role: string }[]
    return roles.length === 1 // all messages same role = likely corrupt
  } catch { return false }
}

/**
 * Get a map of doubao_id → updated_at for all local conversations (used for import early-termination).
 * Only includes fully imported conversations (import_stage = 'full'), not title-only ones.
 * @deprecated Use getLocalTimestampMapByVendor instead
 */
export function getLocalTimestampMap(): Map<string, string> {
  const rows = db().prepare("SELECT doubao_id, updated_at FROM conversations WHERE doubao_id IS NOT NULL AND message_count > 0 AND import_stage = 'full'").all() as { doubao_id: string; updated_at: string }[]
  const map = new Map<string, string>()
  for (const row of rows) {
    if (row.doubao_id && row.updated_at) map.set(row.doubao_id, row.updated_at)
  }
  return map
}

/**
 * Get a map of doubao_id → title for fully-imported conversations that already
 * have a real (non-placeholder) title. Used to skip the expensive per-conversation
 * in-page title fetch during re-import — we reuse the stored title instead.
 */
export function getLocalTitleMap(): Map<string, string> {
  const rows = db().prepare("SELECT doubao_id, title FROM conversations WHERE doubao_id IS NOT NULL AND import_stage = 'full' AND title IS NOT NULL AND title != '' AND title != '未命名对话'").all() as { doubao_id: string; title: string }[]
  const map = new Map<string, string>()
  for (const row of rows) {
    if (row.doubao_id && row.title) map.set(row.doubao_id, row.title)
  }
  return map
}

/**
 * Get the content of the newest stored message for a conversation (highest seq_order).
 * Used by the re-import skip-check to detect changes via content comparison for
 * conversations whose stored max_msg_index is unavailable (legacy imports created
 * before that column existed, where it defaults to 0 and would otherwise always
 * look "changed" and force a full re-scrape).
 */
export function getNewestMessageContent(conversationId: string): string | null {
  try {
    const row = db().prepare('SELECT content FROM messages WHERE conversation_id = ? ORDER BY seq_order DESC LIMIT 1').get(conversationId) as { content: string } | undefined
    return row ? row.content : null
  } catch { return null }
}

/**
 * Update the stored maximum message index for a conversation. Used to self-heal
 * max_msg_index for legacy imports during a re-import so the fast index-based
 * skip-check works on subsequent re-imports without re-scraping.
 */
export function updateMaxMsgIndex(conversationId: string, maxIdx: number): void {
  try {
    db().prepare('UPDATE conversations SET max_msg_index = ? WHERE id = ?').run(maxIdx, conversationId)
  } catch { /* ignore */ }
}

/**
 * Get a map of vendor_id → updated_at for a specific vendor (used for import early-termination).
 * Only includes fully imported conversations (import_stage = 'full'), not title-only ones.
 */
export function getLocalTimestampMapByVendor(vendor: string): Map<string, string> {
  const rows = db().prepare("SELECT vendor_id, updated_at FROM conversations WHERE vendor = ? AND vendor_id IS NOT NULL AND message_count > 0 AND import_stage = 'full'").all(vendor) as { vendor_id: string; updated_at: string }[]
  const map = new Map<string, string>()
  for (const row of rows) {
    if (row.vendor_id && row.updated_at) map.set(row.vendor_id, row.updated_at)
  }
  return map
}

/**
 * Update timestamps for an existing conversation (used when skipping re-import but we have better time data).
 * @deprecated Use updateConversationTimestampsByVendor instead
 */
export function updateConversationTimestamps(doubaoId: string, timestamps: { created_at?: string; updated_at?: string; title?: string }): void {
  const sets: string[] = []
  const vals: any[] = []
  if (timestamps.updated_at) { sets.push('updated_at = ?'); vals.push(timestamps.updated_at) }
  if (timestamps.created_at) { sets.push('created_at = ?'); vals.push(timestamps.created_at) }
  if (timestamps.title) { sets.push('title = ?'); vals.push(timestamps.title) }
  if (sets.length === 0) return
  vals.push(doubaoId)
  db().prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE doubao_id = ?`).run(...vals)
}

/**
 * Update timestamps for an existing conversation by vendor + vendor_id.
 */
export function updateConversationTimestampsByVendor(vendor: string, vendorId: string, timestamps: { created_at?: string; updated_at?: string }): void {
  const sets: string[] = []
  const vals: any[] = []
  if (timestamps.updated_at) { sets.push('updated_at = ?'); vals.push(timestamps.updated_at) }
  if (timestamps.created_at) { sets.push('created_at = ?'); vals.push(timestamps.created_at) }
  if (sets.length === 0) return
  vals.push(vendor, vendorId)
  db().prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE vendor = ? AND vendor_id = ?`).run(...vals)
}

/**
 * Insert or update conversation metadata only (title, timestamps) — no messages.
 * Used for Stage 1 (titles-only) import. Sets import_stage = 'titles'.
 */
export function upsertConversationMeta(data: {
  doubao_id?: string
  vendor?: string
  vendor_id?: string
  title: string
  source_url?: string
  created_at?: string
  updated_at?: string
  group_name?: string | null
}): Conversation {
  const vendor = data.vendor || 'doubao'
  const vendorId = data.vendor_id || data.doubao_id || null

  let existing: Conversation | undefined
  if (vendorId) {
    existing = db().prepare('SELECT * FROM conversations WHERE vendor = ? AND vendor_id = ?').get(vendor, vendorId) as Conversation | undefined
    if (!existing && data.doubao_id) {
      existing = db().prepare('SELECT * FROM conversations WHERE doubao_id = ?').get(data.doubao_id) as Conversation | undefined
    }
  }

  if (existing) {
    // Don't overwrite a good (real) title with the unnamed fallback — but DO
    // overwrite a junk/JSON-blob title left by an earlier pre-fix import.
    const newTitle = resolveImportTitle(existing.title || '', data.title)
    const sets: string[] = ['title = ?', 'import_stage = ?', "status = 'active'"]
    const vals: any[] = [newTitle, existing.import_stage === 'full' ? 'full' : 'titles']
    // Only touch group_name when the caller supplied one — an import without
    // group data must never clear a group captured earlier.
    if (data.group_name !== undefined) { sets.push('group_name = ?'); vals.push(data.group_name ?? null) }
    if (data.updated_at) { sets.push('updated_at = ?'); vals.push(data.updated_at) }
    if (data.created_at) { sets.push('created_at = ?'); vals.push(data.created_at) }
    vals.push(existing.id)
    db().prepare(`UPDATE conversations SET ${sets.join(', ')} WHERE id = ?`).run(...vals)
    return db().prepare('SELECT * FROM conversations WHERE id = ?').get(existing.id) as Conversation
  } else {
    const id = uuidv4()
    const cols = ['id', 'doubao_id', 'vendor', 'vendor_id', 'title', 'source_url', 'message_count', 'max_msg_index', 'import_stage']
    const vals: any[] = [id, data.doubao_id || vendorId, vendor, vendorId, data.title, data.source_url || null, 0, 0, 'titles']
    if (data.group_name !== undefined) { cols.push('group_name'); vals.push(data.group_name ?? null) }
    if (data.created_at) { cols.push('created_at'); vals.push(data.created_at) }
    if (data.updated_at) { cols.push('updated_at'); vals.push(data.updated_at) }
    const placeholders = cols.map(() => '?').join(', ')
    db().prepare(`INSERT INTO conversations (${cols.join(', ')}) VALUES (${placeholders})`).run(...vals)
    return db().prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Conversation
  }
}

export function upsertConversation(data: {
  doubao_id?: string
  vendor?: string
  vendor_id?: string
  title: string
  source_url?: string
  created_at?: string
  updated_at?: string
  max_msg_index?: number
  group_name?: string | null
  messages: { role: 'user' | 'assistant'; content: string; attachments?: AttachmentInput[] }[]
}): Conversation {
  const vendor = data.vendor || 'doubao'
  const vendorId = data.vendor_id || data.doubao_id || null

  // Look up by vendor+vendor_id first, fall back to doubao_id for backward compat
  let existing: Conversation | undefined
  if (vendorId) {
    existing = db().prepare('SELECT * FROM conversations WHERE vendor = ? AND vendor_id = ?').get(vendor, vendorId) as Conversation | undefined
    if (!existing && data.doubao_id) {
      existing = db().prepare('SELECT * FROM conversations WHERE doubao_id = ?').get(data.doubao_id) as Conversation | undefined
    }
  }

  if (existing) {
    // Update: delete old messages and re-insert
    // Use provided updated_at (doubao's last message time) or fallback to now
    const updatedAt = data.updated_at || null
    // Don't overwrite a good (real) title with the unnamed fallback — but DO
    // overwrite a junk/JSON-blob title left by an earlier pre-fix import.
    const newTitle = resolveImportTitle(existing.title || '', data.title)
    const maxIdx = data.max_msg_index || 0
    // Only touch group_name when the caller supplied one — an import without
    // group data must never clear a group captured earlier.
    const groupSet = data.group_name !== undefined ? ', group_name = ?' : ''
    const groupVals = data.group_name !== undefined ? [data.group_name ?? null] : []
    const updateConv = updatedAt
      ? db().prepare(`UPDATE conversations SET title = ?, message_count = ?, max_msg_index = ?, import_stage = 'full', updated_at = ?${groupSet} WHERE id = ?`)
      : db().prepare(`UPDATE conversations SET title = ?, message_count = ?, max_msg_index = ?, import_stage = 'full', updated_at = datetime('now','localtime')${groupSet} WHERE id = ?`)
    db().prepare('DELETE FROM messages WHERE conversation_id = ?').run(existing.id)

    const insertMsg = db().prepare(`
      INSERT INTO messages (id, conversation_id, role, content, seq_order)
      VALUES (?, ?, ?, ?, ?)
    `)

    const txn = db().transaction(() => {
      if (updatedAt) {
        updateConv.run(newTitle, data.messages.length, maxIdx, updatedAt, ...groupVals, existing.id)
      } else {
        updateConv.run(newTitle, data.messages.length, maxIdx, ...groupVals, existing.id)
      }
      data.messages.forEach((msg, i) => {
        const msgId = uuidv4()
        insertMsg.run(msgId, existing.id, msg.role, msg.content, i)
        if (msg.attachments && msg.attachments.length > 0) {
          insertMessageAttachments(msgId, msg.attachments)
        }
      })
    })
    txn()

    return db().prepare('SELECT * FROM conversations WHERE id = ?').get(existing.id) as Conversation
  } else {
    const id = uuidv4()
    // Build INSERT dynamically based on which timestamps are provided
    const cols = ['id', 'doubao_id', 'vendor', 'vendor_id', 'title', 'source_url', 'message_count', 'max_msg_index', 'import_stage']
    const vals: any[] = [id, data.doubao_id || vendorId, vendor, vendorId, data.title, data.source_url || null, data.messages.length, data.max_msg_index || 0, 'full']
    if (data.group_name !== undefined) { cols.push('group_name'); vals.push(data.group_name ?? null) }
    if (data.created_at) { cols.push('created_at'); vals.push(data.created_at) }
    if (data.updated_at) { cols.push('updated_at'); vals.push(data.updated_at) }
    const placeholders = cols.map(() => '?').join(', ')
    const insertConv = db().prepare(`INSERT INTO conversations (${cols.join(', ')}) VALUES (${placeholders})`)

    const insertMsg = db().prepare(`
      INSERT INTO messages (id, conversation_id, role, content, seq_order)
      VALUES (?, ?, ?, ?, ?)
    `)

    const txn = db().transaction(() => {
      insertConv.run(...vals)
      data.messages.forEach((msg, i) => {
        const msgId = uuidv4()
        insertMsg.run(msgId, id, msg.role, msg.content, i)
        if (msg.attachments && msg.attachments.length > 0) {
          insertMessageAttachments(msgId, msg.attachments)
        }
      })
    })
    txn()

    return db().prepare('SELECT * FROM conversations WHERE id = ?').get(id) as Conversation
  }
}

export function batchUpdateStatus(ids: string[], status: string): number {
  const placeholders = ids.map(() => '?').join(',')
  let sql: string
  const bindings: any[] = [...ids]

  if (status === 'deleted') {
    sql = `UPDATE conversations SET status = ?, deleted_at = datetime('now','localtime'), updated_at = datetime('now','localtime') WHERE id IN (${placeholders})`
  } else {
    sql = `UPDATE conversations SET status = ?, deleted_at = NULL, updated_at = datetime('now','localtime') WHERE id IN (${placeholders})`
  }

  return db().prepare(sql).run(status, ...bindings).changes
}

export function purgeConversations(ids: string[]): number {
  const placeholders = ids.map(() => '?').join(',')
  return db().prepare(`DELETE FROM conversations WHERE id IN (${placeholders})`).run(...ids).changes
}

export function purgeAllDeletedConversations(): number {
  return db().prepare(`DELETE FROM conversations WHERE status = 'deleted'`).run().changes
}

// ─── Tag Queries & Mutations ──────────────────────────

export function listTags(): Tag[] {
  return db().prepare(`
    SELECT t.*, COUNT(ct.conversation_id) as conversation_count
    FROM tags t
    LEFT JOIN conversation_tags ct ON t.id = ct.tag_id
    GROUP BY t.id
    ORDER BY t.name
  `).all() as Tag[]
}

export function createTag(name: string, color?: string): Tag {
  const result = db().prepare('INSERT INTO tags (name, color) VALUES (?, ?)').run(name, color || '#409EFF')
  return db().prepare('SELECT * FROM tags WHERE id = ?').get(result.lastInsertRowid) as Tag
}

export function updateTag(id: number, data: { name?: string; color?: string }): Tag {
  if (data.name) db().prepare('UPDATE tags SET name = ? WHERE id = ?').run(data.name, id)
  if (data.color) db().prepare('UPDATE tags SET color = ? WHERE id = ?').run(data.color, id)
  return db().prepare('SELECT * FROM tags WHERE id = ?').get(id) as Tag
}

export function deleteTag(id: number): void {
  db().prepare('DELETE FROM tags WHERE id = ?').run(id)
}

export function batchAssignTags(conversationIds: string[], tagIds: number[]): number {
  const stmt = db().prepare('INSERT OR IGNORE INTO conversation_tags (conversation_id, tag_id) VALUES (?, ?)')
  let count = 0
  const txn = db().transaction(() => {
    for (const cid of conversationIds) {
      for (const tid of tagIds) {
        count += stmt.run(cid, tid).changes
      }
    }
  })
  txn()
  return count
}

export function batchRemoveTags(conversationIds: string[], tagIds: number[]): number {
  const stmt = db().prepare('DELETE FROM conversation_tags WHERE conversation_id = ? AND tag_id = ?')
  let count = 0
  const txn = db().transaction(() => {
    for (const cid of conversationIds) {
      for (const tid of tagIds) {
        count += stmt.run(cid, tid).changes
      }
    }
  })
  txn()
  return count
}

// ─── Knowledge Cards ──────────────────────────────────

export function listKnowledgeCards(params?: {
  page?: number
  pageSize?: number
  keyword?: string
}): PaginatedResult<KnowledgeCard> {
  const page = params?.page || 1
  const pageSize = params?.pageSize || 100
  const keyword = params?.keyword?.trim()
  const offset = (page - 1) * pageSize

  if (keyword) {
    const like = `%${keyword}%`
    const total = (db().prepare('SELECT COUNT(*) as total FROM knowledge_cards WHERE title LIKE ? OR content LIKE ?').get(like, like) as any).total
    const items = db().prepare('SELECT * FROM knowledge_cards WHERE title LIKE ? OR content LIKE ? ORDER BY updated_at DESC LIMIT ? OFFSET ?')
      .all(like, like, pageSize, offset) as KnowledgeCard[]
    return { items, total }
  }

  const total = (db().prepare('SELECT COUNT(*) as total FROM knowledge_cards').get() as any).total
  const items = db().prepare('SELECT * FROM knowledge_cards ORDER BY updated_at DESC LIMIT ? OFFSET ?')
    .all(pageSize, offset) as KnowledgeCard[]
  return { items, total }
}

export function getKnowledgeCard(id: number): KnowledgeCard | null {
  return (db().prepare('SELECT * FROM knowledge_cards WHERE id = ?').get(id) as KnowledgeCard) || null
}

export function createKnowledgeCard(title: string, content: string, sourceIds: string[]): KnowledgeCard {
  // If extracting from the exact same set of conversations, update existing card
  const sourceJson = JSON.stringify(sourceIds)
  const existing = db().prepare(
    'SELECT * FROM knowledge_cards WHERE source_conversation_ids = ?'
  ).get(sourceJson) as KnowledgeCard | undefined

  if (existing) {
    db().prepare(
      "UPDATE knowledge_cards SET title = ?, content = ?, updated_at = datetime('now','localtime') WHERE id = ?"
    ).run(title, content, existing.id)
    return db().prepare('SELECT * FROM knowledge_cards WHERE id = ?').get(existing.id) as KnowledgeCard
  }

  const result = db().prepare(
    'INSERT INTO knowledge_cards (title, content, source_conversation_ids) VALUES (?, ?, ?)'
  ).run(title, content, sourceJson)
  return db().prepare('SELECT * FROM knowledge_cards WHERE id = ?').get(result.lastInsertRowid) as KnowledgeCard
}

export function updateKnowledgeCard(id: number, data: { title?: string; content?: string }): KnowledgeCard {
  if (data.title !== undefined) {
    db().prepare("UPDATE knowledge_cards SET title = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(data.title, id)
  }
  if (data.content !== undefined) {
    db().prepare("UPDATE knowledge_cards SET content = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(data.content, id)
  }
  return db().prepare('SELECT * FROM knowledge_cards WHERE id = ?').get(id) as KnowledgeCard
}

export function deleteKnowledgeCard(id: number): void {
  db().prepare('DELETE FROM knowledge_cards WHERE id = ?').run(id)
}

// ─── Generated Notes ──────────────────────────────────

interface GeneratedNoteRow {
  id: number
  title: string
  format: 'brief' | 'single' | 'folder'
  repo_url: string | null
  local_folder: string
  rel_paths: string
  source_conversation_ids: string
  content_hash: string | null
  created_at: string
}

export interface GeneratedNote extends Omit<GeneratedNoteRow, 'rel_paths' | 'source_conversation_ids'> {
  rel_paths: string[]
  source_conversation_ids: string[]
}

function parseJsonStringArray(raw: string): string[] {
  try {
    const value = JSON.parse(raw)
    return Array.isArray(value) ? value.filter((v) => typeof v === 'string') : []
  } catch {
    return []
  }
}

function toGeneratedNote(row: GeneratedNoteRow): GeneratedNote {
  return {
    ...row,
    rel_paths: parseJsonStringArray(row.rel_paths),
    source_conversation_ids: parseJsonStringArray(row.source_conversation_ids)
  }
}

export function listGeneratedNotes(params?: {
  page?: number
  pageSize?: number
}): PaginatedResult<GeneratedNote> {
  const page = params?.page || 1
  const pageSize = params?.pageSize || 50
  const offset = (page - 1) * pageSize
  const total = (db().prepare('SELECT COUNT(*) as total FROM generated_notes').get() as any).total
  const rows = db()
    .prepare(
      'SELECT * FROM generated_notes ORDER BY created_at DESC, id DESC LIMIT ? OFFSET ?'
    )
    .all(pageSize, offset) as GeneratedNoteRow[]
  return { items: rows.map(toGeneratedNote), total }
}

export function getGeneratedNote(id: number): GeneratedNote | null {
  const row = db().prepare('SELECT * FROM generated_notes WHERE id = ?').get(id) as
    | GeneratedNoteRow
    | undefined
  return row ? toGeneratedNote(row) : null
}

/** §12.5 outdated detection scans every note (the table is user-scale, not message-scale). */
export function selectAllGeneratedNotes(): GeneratedNote[] {
  const rows = db()
    .prepare('SELECT * FROM generated_notes ORDER BY created_at DESC, id DESC')
    .all() as GeneratedNoteRow[]
  return rows.map(toGeneratedNote)
}

export function createGeneratedNote(data: {
  title: string
  format?: 'brief' | 'single' | 'folder'
  localFolder: string
  relPaths: string[]
  sourceConversationIds: string[]
  repoUrl?: string | null
  /** Snapshot hash of the source conversations (design §5; outdated check is Phase 2). */
  contentHash?: string | null
}): GeneratedNote {
  const result = db()
    .prepare(
      `INSERT INTO generated_notes
         (title, format, repo_url, local_folder, rel_paths, source_conversation_ids, content_hash)
       VALUES (?, ?, ?, ?, ?, ?, ?)`
    )
    .run(
      data.title,
      data.format || 'single',
      data.repoUrl || null,
      data.localFolder,
      JSON.stringify(data.relPaths),
      JSON.stringify(data.sourceConversationIds),
      data.contentHash ?? null
    )
  return getGeneratedNote(result.lastInsertRowid as number)!
}

export function deleteGeneratedNote(id: number): void {
  db().prepare('DELETE FROM generated_notes WHERE id = ?').run(id)
}

/** Regenerate path (plan §5 避免重复): refresh the existing row in place
 *  instead of inserting a second history entry for the same on-disk files.
 *  Returns null when the record vanished in the meantime. */
export function updateGeneratedNote(
  id: number,
  data: {
    title: string
    format?: 'brief' | 'single' | 'folder'
    localFolder: string
    relPaths: string[]
    sourceConversationIds: string[]
    repoUrl?: string | null
    contentHash?: string | null
  }
): GeneratedNote | null {
  const result = db()
    .prepare(
      `UPDATE generated_notes
         SET title = ?, format = ?, repo_url = ?, local_folder = ?,
             rel_paths = ?, source_conversation_ids = ?, content_hash = ?,
             created_at = datetime('now','localtime')
       WHERE id = ?`
    )
    .run(
      data.title,
      data.format || 'single',
      data.repoUrl ?? null,
      data.localFolder,
      JSON.stringify(data.relPaths),
      JSON.stringify(data.sourceConversationIds),
      data.contentHash ?? null,
      id
    )
  if (result.changes === 0) return null
  return getGeneratedNote(id)
}

/** Design Phase 1/§7: per-conversation note-doc counts feeding the list badge
 *  (has-doc-map). Scans generated_notes' source id arrays — cheap at desktop
 *  scale, and keeps the JSON source list as the single source of truth. */
export function getNoteDocCountMap(conversationIds: string[]): Record<string, number> {
  const map: Record<string, number> = {}
  if (conversationIds.length === 0) return map
  const wanted = new Set(conversationIds)
  const rows = db()
    .prepare('SELECT source_conversation_ids FROM generated_notes')
    .all() as { source_conversation_ids: string }[]
  for (const row of rows) {
    let ids: unknown
    try {
      ids = JSON.parse(row.source_conversation_ids)
    } catch {
      continue
    }
    if (!Array.isArray(ids)) continue
    for (const id of ids) {
      if (typeof id === 'string' && wanted.has(id)) {
        map[id] = (map[id] || 0) + 1
      }
    }
  }
  return map
}

export function updateConversationSummary(id: string, summary: string): void {
  db().prepare("UPDATE conversations SET summary = ?, updated_at = datetime('now','localtime') WHERE id = ?").run(summary, id)
}

// ─── Settings ─────────────────────────────────────────

export function getSetting(key: string): string | null {
  const row = db().prepare('SELECT value FROM settings WHERE key = ?').get(key) as { value: string } | undefined
  if (!row) return null
  // Secret keys are stored encrypted; decrypt transparently for callers.
  if (isSecretKey(key)) {
    return decryptSecret(row.value)
  }
  return row.value
}

export function setSetting(key: string, value: string): void {
  // Secret keys are encrypted at rest before being written to the DB.
  const stored = isSecretKey(key) ? encryptSecret(value) : value
  db().prepare('INSERT OR REPLACE INTO settings (key, value) VALUES (?, ?)').run(key, stored)
}

/** Remove a settings row entirely (e.g. retiring a migrated credential key). */
export function deleteSetting(key: string): void {
  db().prepare('DELETE FROM settings WHERE key = ?').run(key)
}

export function getAllSettings(): Record<string, string> {
  const rows = db().prepare('SELECT key, value FROM settings').all() as { key: string; value: string }[]
  const result: Record<string, string> = {}
  for (const row of rows) {
    if (isSecretKey(row.key)) {
      // DB holds ciphertext; expose only a mask to the renderer (never the plaintext).
      const plain = decryptSecret(row.value)
      result[row.key] = plain ? maskSecret(plain) : ''
    } else {
      result[row.key] = row.value
    }
  }
  return result
}

/**
 * One-time settings migration. New installs (no conversations yet) keep the
 * unset `ai_provider`, which the app resolves to the new DeepSeek default.
 * Existing users who relied on the legacy implicit Doubao default (provider
 * never configured) keep Doubao so AI features don't silently break.
 */
export function applySettingMigrations(): void {
  const provider = getSetting('ai_provider')
  if (provider) return
  let hasData = false
  try {
    const row = db().prepare('SELECT COUNT(*) AS c FROM conversations').get() as { c: number }
    hasData = row.c > 0
  } catch {
    hasData = false
  }
  if (hasData) setSetting('ai_provider', 'doubao')
}

/**
 * Return a single setting value safe to expose to the renderer: secret keys are
 * masked (never the plaintext), non-secret keys are returned as-is. Use this for
 * any IPC handler that returns a single setting to the UI so the renderer never
 * receives a decrypted secret. (Security guideline: UI only ever sees the mask.)
 */
export function getSettingMasked(key: string): string | null {
  const raw = getSetting(key)
  if (raw == null) return null
  return isSecretKey(key) ? maskSecret(raw) : raw
}

/** Mask a secret for display, keeping only the last 4 chars visible. */
function maskSecret(plain: string): string {
  if (plain.length <= 4) return '****'
  return '****' + plain.slice(-4)
}

/**
 * Surface secret-storage health to the renderer so it can warn the user when
 * encryption is inactive (plaintext at rest) or a saved secret is unrecoverable.
 * See code-review #1/#2/#5.
 *
 * `decryptFailed` is process-wide and sticky, but it can be set by a legacy
 * secret that the AI-profile migration then retires in the same startup. Health
 * describes the CURRENT saved keys: once no secret rows remain, there is no
 * saved key for the user to re-enter.
 */
export function getSecretStorageHealth(): { encryptionActive: boolean; decryptFailed: boolean } {
  const status = getSecretStorageStatus()
  if (!status.decryptFailed) return status
  const rows = db().prepare('SELECT key FROM settings').all() as { key: string }[]
  const hasSavedSecret = rows.some((row) => isSecretKey(row.key))
  return { ...status, decryptFailed: hasSavedSecret }
}

/**
 * Fix conversations that have "未命名对话" title by using their first user message as title.
 * Returns the number of titles fixed.
 */
export function fixBadTitles(): number {
  const badConvs = db().prepare(`
    SELECT c.id, c.doubao_id
    FROM conversations c
    WHERE (c.title = '未命名对话' OR c.title IS NULL OR c.title = '')
      AND c.status = 'active'
  `).all() as { id: string; doubao_id: string }[]

  if (badConvs.length === 0) return 0

  let fixed = 0
  const updateStmt = db().prepare(`UPDATE conversations SET title = ? WHERE id = ?`)
  const firstMsgStmt = db().prepare(`
    SELECT content FROM messages
    WHERE conversation_id = ? AND role = 'user'
    ORDER BY seq_order ASC
    LIMIT 1
  `)

  for (const conv of badConvs) {
    const msg = firstMsgStmt.get(conv.id) as { content: string } | undefined
    if (msg && msg.content) {
      const title = msg.content.replace(/\n/g, ' ').substring(0, 50).trim()
      if (title) {
        updateStmt.run(title, conv.id)
        fixed++
      }
    }
  }

  return fixed
}

/**
 * Diagnostic: dump title status for all active conversations.
 */
export function dumpTitleStatus(): { total: number; bad: number; details: { id: string; doubao_id: string; title: string; message_count: number; firstUserMsg: string }[] } {
  const all = db().prepare(`
    SELECT id, doubao_id, title, message_count
    FROM conversations
    WHERE status = 'active'
    ORDER BY created_at DESC
    LIMIT 30
  `).all() as { id: string; doubao_id: string; title: string; message_count: number }[]

  const firstMsgStmt = db().prepare(`
    SELECT content FROM messages
    WHERE conversation_id = ? AND role = 'user'
    ORDER BY seq_order ASC
    LIMIT 1
  `)

  const details = all.map(c => {
    const msg = firstMsgStmt.get(c.id) as { content: string } | undefined
    return {
      id: c.id,
      doubao_id: c.doubao_id,
      title: c.title || '(null)',
      message_count: c.message_count,
      firstUserMsg: (msg?.content || '').substring(0, 60)
    }
  })

  const bad = details.filter(d => !d.title || d.title === '未命名对话' || d.title === '(null)').length

  return { total: details.length, bad, details }
}

export function getDbStats(): { size: number; conversationCount: number; messageCount: number } {
  const conversationCount = (db().prepare('SELECT COUNT(*) as c FROM conversations').get() as any).c
  const messageCount = (db().prepare('SELECT COUNT(*) as c FROM messages').get() as any).c
  let size = 0
  try {
    const fs = require('fs')
    const dbPath = defaultDbPath()
    size = fs.statSync(dbPath).size
  } catch {
    // ignore — may fail in tests or custom db path
  }
  return { size, conversationCount, messageCount }
}

// ─── Prompt Templates ─────────────────────────────────

export function listPromptTemplates(): PromptTemplate[] {
  return db().prepare('SELECT key, prompt, updated_at FROM prompt_templates ORDER BY key').all() as PromptTemplate[]
}

export function getPromptTemplate(key: string): PromptTemplate | null {
  return (db().prepare('SELECT key, prompt, updated_at FROM prompt_templates WHERE key = ?').get(key) as PromptTemplate) || null
}

export function updatePromptTemplate(key: string, prompt: string): void {
  db().prepare("INSERT OR REPLACE INTO prompt_templates (key, prompt, updated_at) VALUES (?, ?, datetime('now','localtime'))").run(key, prompt)
}

export function resetPromptTemplate(key: string): void {
  db().prepare('DELETE FROM prompt_templates WHERE key = ?').run(key)
}

/**
 * Convenience: get the prompt text for a given key.
 * Returns null if not found — caller should use a hardcoded fallback.
 */
export function getPrompt(key: string): string | null {
  const row = db().prepare('SELECT prompt FROM prompt_templates WHERE key = ?').get(key) as { prompt: string } | undefined
  return row ? row.prompt : null
}
