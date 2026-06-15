const Database = require('better-sqlite3')
const path = require('path')
const dbPath = path.join(process.env.APPDATA, 'doujia', 'doujia.db')
const db = new Database(dbPath)

// WebRTC in local DB
const webrtc = db.prepare("SELECT id, doubao_id, title, message_count, updated_at FROM conversations WHERE title LIKE '%WebRTC%'").all()
console.log('=== Local DB ===')
console.log('WebRTC:', JSON.stringify(webrtc, null, 2))

// Also check 出海
const dev = db.prepare("SELECT id, doubao_id, title, message_count, updated_at FROM conversations WHERE title LIKE '%出海%'").all()
console.log('出海:', JSON.stringify(dev, null, 2))

db.close()
process.exit(0)
