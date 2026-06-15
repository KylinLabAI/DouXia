const Database = require('better-sqlite3')
const path = require('path')
const dbPath = path.join(process.env.APPDATA, 'doujia', 'doujia.db')
const db = new Database(dbPath)

const r = db.prepare("SELECT id, doubao_id, title, message_count, updated_at FROM conversations WHERE title LIKE '%WebRTC%'").all()
console.log('WebRTC conv:', JSON.stringify(r, null, 2))

if (r.length > 0) {
  const msgs = db.prepare('SELECT role, substr(content, 1, 80) as preview FROM messages WHERE conversation_id = ? ORDER BY rowid DESC LIMIT 8').all(r[0].id)
  console.log('Last 8 messages (newest first):')
  msgs.forEach((m, i) => console.log(`  ${i}: [${m.role}] ${m.preview}`))

  const total = db.prepare('SELECT count(*) as cnt FROM messages WHERE conversation_id = ?').get(r[0].id)
  console.log('Total messages:', total.cnt)
}

db.close()
process.exit(0)
