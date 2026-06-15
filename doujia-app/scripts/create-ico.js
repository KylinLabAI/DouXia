// Create a simple ICO file from PNG images
// ICO format: header + directory entries + PNG data
const fs = require('fs')
const path = require('path')

const resourceDir = path.join(__dirname, '..', 'resources')
const icon256 = fs.readFileSync(path.join(resourceDir, 'icon.png'))

// ICO header: 2 bytes reserved, 2 bytes type (1=icon), 2 bytes count
const header = Buffer.alloc(6)
header.writeUInt16LE(0, 0) // reserved
header.writeUInt16LE(1, 2) // type = icon
header.writeUInt16LE(1, 4) // 1 image

// Directory entry (16 bytes): width, height, colors, reserved, planes, bpp, size, offset
const entry = Buffer.alloc(16)
entry.writeUInt8(0, 0)    // width (0 = 256)
entry.writeUInt8(0, 1)    // height (0 = 256)
entry.writeUInt8(0, 2)    // color palette
entry.writeUInt8(0, 3)    // reserved
entry.writeUInt16LE(1, 4) // color planes
entry.writeUInt16LE(32, 6) // bits per pixel
entry.writeUInt32LE(icon256.length, 8)  // image size
entry.writeUInt32LE(6 + 16, 12)         // offset (after header + 1 entry)

const ico = Buffer.concat([header, entry, icon256])
const outPath = path.join(resourceDir, 'icon.ico')
fs.writeFileSync(outPath, ico)
console.log('Saved ICO to', outPath, '(' + ico.length + ' bytes)')
