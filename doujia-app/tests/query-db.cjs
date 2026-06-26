const { app } = require('electron')
app.disableHardwareAcceleration()
app.on('ready', () => {
  const path = require('path')
  const os = require('os')
  const Database = require('better-sqlite3')
  const dbPath = path.join(os.homedir(), 'AppData', 'Roaming', 'douxia', 'douxia.db')
  console.log('DB path:', dbPath)
  const fs = require('fs')
  if (!fs.existsSync(dbPath)) {
    console.log('DB file NOT FOUND! Trying Electron default path...')
    const altPath = path.join(app.getPath('userData'), 'douxia.db')
    console.log('Alt path:', altPath)
  }
  const db = new Database(dbPath, { readonly: true })
  
  console.log('\n=== All Conversations ===')
  const rows = db.prepare('SELECT id, doubao_id, title, message_count, vendor, status, created_at, updated_at FROM conversations ORDER BY updated_at DESC').all()
  rows.forEach(r => {
    console.log(`${r.message_count} msgs | ${r.title.substring(0,50).padEnd(50)} | ${r.vendor} | ${r.doubao_id || ''}`)
  })

  console.log('\n=== Conversations with 0 messages ===')
  const zeroRows = rows.filter(r => r.message_count === 0)
  zeroRows.forEach(r => {
    console.log(`  "${r.title}" (doubao_id=${r.doubao_id}, id=${r.id})`)
  })

  // Check if "电动自行车" exists
  console.log('\n=== 电动自行车 search ===')
  const bikeRows = db.prepare("SELECT * FROM conversations WHERE title LIKE '%电动自行车%'").all()
  if (bikeRows.length === 0) {
    console.log('Not found by title. Checking all titles...')
    rows.forEach(r => {
      if (r.title.includes('电动') || r.title.includes('自行车')) {
        console.log(`  Found: "${r.title}" (${r.message_count} msgs, id=${r.id})`)
      }
    })
  } else {
    bikeRows.forEach(r => {
      console.log(`  "${r.title}" - ${r.message_count} msgs, doubao_id=${r.doubao_id}`)
      const msgs = db.prepare('SELECT id, role, content FROM messages WHERE conversation_id = ? ORDER BY seq_order').all(r.id)
      console.log(`  Messages in DB: ${msgs.length}`)
      msgs.forEach((m, i) => console.log(`    [${i}] ${m.role}: ${m.content.substring(0, 80)}`))
    })
  }

  db.close()
  process.exit(0)
})
