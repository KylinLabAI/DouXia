const Database = require('better-sqlite3')
const path = require('path')
const dbPath = path.join(process.env.APPDATA, 'doujia', 'doujia.db')
const db = new Database(dbPath)

const r = db.prepare("SELECT id, doubao_id, title, message_count, updated_at FROM conversations WHERE title LIKE '%WebRTC%'").get()
console.log('Conv:', JSON.stringify(r))

if (r) {
  const msgs = db.prepare('SELECT seq_order, role, substr(content, 1, 100) as preview FROM messages WHERE conversation_id = ? ORDER BY seq_order ASC').all(r.id)
  console.log(`\nAll ${msgs.length} messages (by seq_order):`)
  msgs.forEach(m => console.log(`  [${m.seq_order}] ${m.role}: ${m.preview}`))
}

db.close()
process.exit(0)
