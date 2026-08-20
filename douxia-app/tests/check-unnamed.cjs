const path = require('path')
const fs = require('fs')
const Database = require('better-sqlite3')
const { douxiaUserDataDir } = require('./douxia-userdata.cjs')

const dbPath = path.join(douxiaUserDataDir(), 'douxia.db')
if (!fs.existsSync(dbPath)) {
  console.error('DB file NOT FOUND at userData:', dbPath, '- Run the DouXia app at least once so the DB is created.')
  process.exit(1)
}
const db = new Database(dbPath, { readonly: true })

console.log('=== 未命名对话 entries ===')
const unnamed = db.prepare("SELECT id, title, vendor, message_count, created_at, updated_at FROM conversations WHERE title LIKE '%未命名%' ORDER BY created_at DESC LIMIT 20").all()
console.log(JSON.stringify(unnamed, null, 2))

console.log('\n=== Total conversation count ===')
const total = db.prepare("SELECT COUNT(*) as count FROM conversations").get()
console.log(total)

console.log('\n=== Recent conversations (last 10) ===')
const recent = db.prepare("SELECT id, title, vendor, message_count, created_at FROM conversations ORDER BY created_at DESC LIMIT 10").all()
console.log(JSON.stringify(recent, null, 2))

db.close()
process.exit(0)
