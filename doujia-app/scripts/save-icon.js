const fs = require('fs')
const path = require('path')

const contentFile = process.argv[2]
const outDir = path.join(__dirname, '..', 'resources')

if (!fs.existsSync(outDir)) fs.mkdirSync(outDir, { recursive: true })

const raw = fs.readFileSync(contentFile, 'utf8')
// Extract base64 between quotes: Result: "xxx"
const match = raw.match(/"([A-Za-z0-9+/=]{100,})"/)
if (!match) {
  console.error('No base64 data found')
  process.exit(1)
}

const buf = Buffer.from(match[1], 'base64')
const outPath = path.join(outDir, 'icon.png')
fs.writeFileSync(outPath, buf)
console.log('Saved icon to', outPath, '(' + buf.length + ' bytes)')
