/**
 * Database test runner — runs via Electron to use the correct better-sqlite3 binary.
 * Usage: npx electron tests/run-db-tests.ts
 *   or:  npx tsx tests/run-db-tests.ts  (if better-sqlite3 is rebuilt for system Node)
 */
import { join } from 'path'
import { unlinkSync, existsSync } from 'fs'

// Mock electron's app module for testing
const mockApp = { getPath: () => '' }
try {
  // Prevent database.ts from importing electron.app at module level
  require('module')._cache = require('module')._cache || {}
} catch { /* ignore */ }

import {
  initDatabase,
  closeDatabase,
  upsertConversation,
  listConversations,
  getConversation,
  batchUpdateStatus,
  listTags,
  createTag,
  batchAssignTags
} from '../src/main/database'

const TEST_DB = join(__dirname, 'test-electron.db')
let passed = 0
let failed = 0
const failures: string[] = []

function setup() {
  for (const ext of ['', '-wal', '-shm']) {
    const f = TEST_DB + ext
    if (existsSync(f)) unlinkSync(f)
  }
  initDatabase(TEST_DB)
}

function teardown() {
  closeDatabase()
  for (const ext of ['', '-wal', '-shm']) {
    const f = TEST_DB + ext
    if (existsSync(f)) unlinkSync(f)
  }
}

function assert(condition: boolean, msg: string) {
  if (!condition) throw new Error(`Assertion failed: ${msg}`)
}

function assertEqual(actual: any, expected: any, msg: string) {
  if (actual !== expected) {
    throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
  }
}

function test(name: string, fn: () => void | Promise<void>) {
  setup()
  try {
    const result = fn()
    if (result instanceof Promise) {
      return result.then(() => {
        console.log(`  ✓ ${name}`)
        passed++
        teardown()
      }).catch((err: Error) => {
        console.log(`  ✗ ${name}: ${err.message}`)
        failed++
        failures.push(`${name}: ${err.message}`)
        teardown()
      })
    }
    console.log(`  ✓ ${name}`)
    passed++
  } catch (err: any) {
    console.log(`  ✗ ${name}: ${err.message}`)
    failed++
    failures.push(`${name}: ${err.message}`)
  }
  teardown()
}

async function runAll() {
  console.log('\n─── upsertConversation ───')

  test('inserts with correct title', () => {
    const conv = upsertConversation({
      doubao_id: '12345',
      title: 'AI算子解释',
      messages: [
        { role: 'user', content: '什么是算子？' },
        { role: 'assistant', content: '算子是一种数学运算符。' }
      ]
    })
    assertEqual(conv.title, 'AI算子解释', 'title')
    assertEqual(conv.doubao_id, '12345', 'doubao_id')
    assertEqual(conv.message_count, 2, 'message_count')
  })

  test('preserves Chinese characters', () => {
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
      assertEqual(conv.title, title, `Chinese title "${title}"`)
    }
  })

  await test('update preserves created_at', async () => {
    const conv1 = upsertConversation({
      doubao_id: '12345',
      title: 'Original',
      messages: [{ role: 'user', content: 'v1' }]
    })
    const origCreated = conv1.created_at
    await new Promise(r => setTimeout(r, 1100))
    const conv2 = upsertConversation({
      doubao_id: '12345',
      title: 'Updated',
      messages: [{ role: 'user', content: 'v2' }, { role: 'assistant', content: 'a2' }]
    })
    assertEqual(conv2.id, conv1.id, 'same id')
    assertEqual(conv2.title, 'Updated', 'updated title')
    assertEqual(conv2.created_at, origCreated, 'created_at preserved')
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
    assert(detail !== null, 'found conversation')
    assertEqual(detail!.messages.length, 3, 'message count')
    assertEqual(detail!.messages[0].content, 'First', 'msg 0')
    assertEqual(detail!.messages[1].content, 'Second', 'msg 1')
    assertEqual(detail!.messages[2].content, 'Third', 'msg 2')
    assertEqual(detail!.messages[0].role, 'user', 'msg 0 role')
  })

  console.log('\n─── batchUpdateStatus ───')

  test('marks as deleted', () => {
    const conv = upsertConversation({
      doubao_id: '111',
      title: 'To Delete',
      messages: [{ role: 'user', content: 'bye' }]
    })
    const count = batchUpdateStatus([conv.id], 'deleted')
    assertEqual(count, 1, 'delete count')
    const detail = getConversation(conv.id)
    assertEqual(detail!.status, 'deleted', 'status')
    assert(detail!.deleted_at !== null, 'deleted_at set')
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
    assertEqual(detail!.status, 'active', 'status')
    assert(detail!.deleted_at === null, 'deleted_at cleared')
  })

  test('excluded from default list', () => {
    const conv = upsertConversation({
      doubao_id: '333',
      title: 'Hidden',
      messages: [{ role: 'user', content: 'x' }]
    })
    batchUpdateStatus([conv.id], 'deleted')
    const result = listConversations({ page: 1, pageSize: 10 })
    assert(!result.items.find(i => i.id === conv.id), 'not in list')
  })

  console.log('\n─── tags ───')

  test('creates and lists', () => {
    createTag('Important', '#ff0000')
    createTag('Archive', '#00ff00')
    const tags = listTags()
    assertEqual(tags.length, 2, 'tag count')
    assert(tags.some(t => t.name === 'Important'), 'has Important')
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
    assertEqual(detail!.tags!.length, 1, 'tag count')
    assertEqual(detail!.tags![0].name, 'Test Tag', 'tag name')
  })

  console.log('\n─── listConversations ───')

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

  // Summary
  console.log(`\n─── Results: ${passed} passed, ${failed} failed ───`)
  if (failures.length > 0) {
    console.log('Failures:')
    failures.forEach(f => console.log(`  • ${f}`))
  }
  process.exit(failed > 0 ? 1 : 0)
}

runAll()
