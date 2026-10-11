// CLI tests — runs via: npx electron tests/cli-test-runner.cjs
// Uses Electron's Node.js which has the correct better-sqlite3 binary.
// Covers DB-backed commands (list/export/cleanup/tags) through runCli and the
// headless import orchestrator via a fake ImportPage (no browser/network).
const { app } = require('electron')

app.disableHardwareAcceleration()
app.on('ready', async () => {
  const path = require('path')
  const fs = require('fs')
  const os = require('os')

  // Transpile TS on the fly. 'dynamic-import': false downlevels `import()`
  // to require() so extensionless .ts specifiers resolve under CJS; native
  // dynamic import would go through the ESM loader, which cannot resolve .ts.
  require('esbuild-register/dist/node').register({
    supported: { 'dynamic-import': false }
  })

  const { runCli } = require('../src/cli/index')
  const { runVendorImport } = require('../src/cli/headless')
  const { loadVendorSpec } = require('../src/cli/specs')
  const database = require('../src/main/database')

  const TMP_ROOT = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-cli-test-'))
  const DB_PATH = path.join(TMP_ROOT, 'cli.db')
  const OUT_DIR = path.join(TMP_ROOT, 'export')

  let passed = 0
  let failed = 0
  const failures = []

  function io() {
    return {
      outText: '',
      errText: '',
      out(t) { this.outText += t + '\n' },
      err(t) { this.errText += t + '\n' }
    }
  }

  async function run(argv) {
    const x = io()
    const code = await runCli(argv, x)
    return { code, out: x.outText, err: x.errText }
  }

  function parseEnvelope(r) {
    try {
      return JSON.parse(r.out)
    } catch (e) {
      throw new Error(`stdout is not a single JSON document: ${r.out.slice(0, 300)}`)
    }
  }

  async function test(name, fn) {
    try {
      await fn()
      console.log(`  \u2713 ${name}`)
      passed++
    } catch (err) {
      console.log(`  \u2717 ${name}: ${err.message}`)
      failed++
      failures.push(`${name}: ${err.message}`)
    }
  }

  function assert(cond, msg) {
    if (!cond) throw new Error(msg)
  }

  function assertEq(actual, expected, msg) {
    if (actual !== expected) {
      throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    }
  }

  async function withOpenDb(fn) {
    database.closeDatabase()
    database.initDatabase(DB_PATH)
    try {
      return await fn()
    } finally {
      database.closeDatabase()
    }
  }

  async function seed() {
    await withOpenDb(() => {
      database.upsertConversation({
        vendor: 'doubao', vendor_id: 'd1', doubao_id: 'd1',
        title: '豆包：Rust 学习路线', group_name: '学习',
        messages: [
          { role: 'user', content: '如何学习 Rust' },
          { role: 'assistant', content: '从 The Book 开始' }
        ]
      })
      database.upsertConversation({
        vendor: 'yuanbao', vendor_id: 'y1',
        title: '腾讯元宝：翻译对比', group_name: '工具',
        messages: [{ role: 'user', content: '翻译一句话' }]
      })
      database.upsertConversation({
        vendor: 'deepseek', vendor_id: 's1',
        title: 'DeepSeek：算法题',
        messages: [{ role: 'user', content: '快排复杂度' }, { role: 'assistant', content: '平均 O(n log n)' }]
      })
      const tag = database.createTag('重要', '#ff0000')
      const conv = database.getConversationByVendorId('doubao', 'd1')
      database.batchAssignTags([conv.id], [tag.id])
    })
  }

  console.log('\n=== CLI Tests (electron) ===\n')
  console.log('--- runCli DB commands ---')

  await seed()

  await test('list --json on seeded DB returns all vendors', async () => {
    const r = await run(['list', '--db', DB_PATH, '--json'])
    assertEq(r.code, 0, 'exit code')
    const env = parseEnvelope(r)
    assertEq(env.ok, true, 'ok')
    assertEq(env.command, 'list', 'command')
    assertEq(env.data.total, 3, 'total')
    const vendors = env.data.items.map((i) => i.vendor).sort()
    assertEq(vendors.join(','), 'deepseek,doubao,yuanbao', 'cross-vendor rows')
  })

  await test('list --vendor filter', async () => {
    const r = await run(['list', '--db', DB_PATH, '--vendor', 'doubao', '--json'])
    assertEq(r.code, 0, 'exit code')
    const env = parseEnvelope(r)
    assertEq(env.data.total, 1, 'doubao total')
    assertEq(env.data.items[0].title, '豆包：Rust 学习路线', 'title')
    assertEq(env.data.items[0].group_name, '学习', 'group_name')
  })

  await test('list --group and --keyword filters', async () => {
    const byGroup = parseEnvelope(await run(['list', '--db', DB_PATH, '--group', '工具', '--json']))
    assertEq(byGroup.data.total, 1, 'group total')
    assertEq(byGroup.data.items[0].vendor, 'yuanbao', 'group vendor')
    const byKeyword = parseEnvelope(await run(['list', '--db', DB_PATH, '--keyword', 'Rust', '--json']))
    assertEq(byKeyword.data.total, 1, 'keyword total')
    assertEq(byKeyword.data.items[0].vendor, 'doubao', 'keyword vendor')
  })

  await test('list --tag filter', async () => {
    const tags = await withOpenDb(() => database.listTags())
    const r = await run(['list', '--db', DB_PATH, '--tag', String(tags[0].id), '--json'])
    const env = parseEnvelope(r)
    assertEq(env.data.total, 1, 'tagged total')
    assertEq(env.data.items[0].vendor, 'doubao', 'tagged vendor')
  })

  await test('list rejects bad flags with usage error', async () => {
    const r = await run(['list', '--db', DB_PATH, '--page', '0', '--json'])
    assertEq(r.code, 2, 'exit code')
    const env = parseEnvelope(r)
    assertEq(env.ok, false, 'ok')
    assertEq(env.error.code, 'USAGE', 'error code')
  })

  await test('export --ids writes markdown files', async () => {
    const conv = await withOpenDb(() => database.getConversationByVendorId('doubao', 'd1'))
    const r = await run(['export', '--db', DB_PATH, '--ids', conv.id, '--out', OUT_DIR, '--json'])
    assertEq(r.code, 0, 'exit code')
    const env = parseEnvelope(r)
    assertEq(env.ok, true, 'ok')
    assertEq(env.data.files.length, 1, 'files written')
    const file = env.data.files[0].path
    assert(fs.existsSync(file), `file missing: ${file}`)
    const body = fs.readFileSync(file, 'utf8')
    assert(body.includes('# 豆包：Rust 学习路线'), 'markdown title')
    assert(body.includes('如何学习 Rust'), 'markdown content')
  })

  await test('export --stdout --json embeds content in envelope', async () => {
    const conv = await withOpenDb(() => database.getConversationByVendorId('yuanbao', 'y1'))
    const r = await run(['export', '--db', DB_PATH, '--ids', conv.id, '--stdout', '--json'])
    assertEq(r.code, 0, 'exit code')
    const env = parseEnvelope(r) // must be ONE parseable JSON doc
    assertEq(env.ok, true, 'ok')
    assert(env.data.content.includes('腾讯元宝：翻译对比'), 'content embedded')
    assert(env.data.files[0].path === '<stdout>', 'stdout marker')
  })

  await test('export missing id -> exit 1, ok:false with data', async () => {
    const r = await run(['export', '--db', DB_PATH, '--ids', 'nope-id', '--out', OUT_DIR, '--json'])
    assertEq(r.code, 1, 'exit code')
    const env = parseEnvelope(r)
    assertEq(env.ok, false, 'ok')
    assertEq(env.error.code, 'IO', 'error code')
    assertEq(env.data.missing.length, 1, 'missing reported')
  })

  await test('export requires --ids or --vendor', async () => {
    const r = await run(['export', '--db', DB_PATH, '--out', OUT_DIR, '--json'])
    assertEq(r.code, 2, 'exit code')
    assertEq(parseEnvelope(r).error.code, 'USAGE', 'error code')
  })

  await test('export --vendor writes every conversation of that vendor', async () => {
    const outDir = path.join(TMP_ROOT, 'export-vendor')
    const r = await run(['export', '--db', DB_PATH, '--vendor', 'doubao', '--out', outDir, '--json'])
    assertEq(r.code, 0, 'exit code')
    const env = parseEnvelope(r)
    assertEq(env.ok, true, 'ok')
    // seeded data: exactly one doubao conversation at this point
    assertEq(env.data.files.length, 1, 'one doubao file')
    assert(fs.existsSync(env.data.files[0].path), 'file written')
  })

  await test('aggregate aliases export with envelope command "aggregate"', async () => {
    const conv = await withOpenDb(() => database.getConversationByVendorId('deepseek', 's1'))
    const outDir = path.join(TMP_ROOT, 'export-aggregate')
    const r = await run(['aggregate', '--db', DB_PATH, '--ids', conv.id, '--out', outDir, '--json'])
    assertEq(r.code, 0, 'exit code')
    const env = parseEnvelope(r)
    assertEq(env.ok, true, 'ok')
    assertEq(env.command, 'aggregate', 'envelope command')
    assertEq(env.data.files.length, 1, 'file written')
  })

  await test('cleanup report and dry-run', async () => {
    const report = await run(['cleanup', '--db', DB_PATH, '--json'])
    assertEq(report.code, 0, 'exit code')
    const env = parseEnvelope(report)
    assertEq(env.data.action, 'report', 'action')
    assertEq(env.data.report.conversationCount, 3, 'conversations')

    const dry = await run(['cleanup', '--db', DB_PATH, '--expire', '30', '--dry-run', '--json'])
    assertEq(dry.code, 0, 'dry-run exit')
    const dryEnv = parseEnvelope(dry)
    assertEq(dryEnv.data.action, 'expire', 'dry action')
    assertEq(dryEnv.data.dryRun, true, 'dryRun')
    assertEq(dryEnv.data.expired, 0, 'nothing expired')
  })

  await test('cleanup rejects negative --expire', async () => {
    const r = await run(['cleanup', '--db', DB_PATH, '--expire', '-1', '--json'])
    assertEq(r.code, 2, 'exit code')
    assertEq(parseEnvelope(r).error.code, 'USAGE', 'error code')
  })

  await test('tags list and csv export', async () => {
    const list = await run(['tags', 'list', '--db', DB_PATH, '--json'])
    assertEq(list.code, 0, 'exit code')
    assertEq(parseEnvelope(list).data.total, 1, 'tag total')

    const csvPath = path.join(TMP_ROOT, 'tags.csv')
    const exp = await run(['tags', 'export', '--db', DB_PATH, '--format', 'csv', '--out', csvPath, '--json'])
    assertEq(exp.code, 0, 'export exit')
    assert(fs.existsSync(csvPath), 'csv written')
    assert(fs.readFileSync(csvPath, 'utf8').includes('重要'), 'csv content')
  })

  await test('unknown command -> usage envelope', async () => {
    const r = await run(['bogus', '--json'])
    assertEq(r.code, 2, 'exit code')
    assertEq(parseEnvelope(r).error.code, 'USAGE', 'error code')
  })

  console.log('\n--- notes (Phase 3) ---')

  const NOTE_DIR = path.join(TMP_ROOT, 'notes')
  const NOTE_MANIFEST = JSON.stringify({
    title: 'CLI 测试笔记',
    topic_slug: 'cli-topic',
    files: [{ rel_path: 'note.md', content: '# CLI 测试笔记\n\n正文' }]
  })

  await test('notes list on an empty history reports total 0', async () => {
    const env = parseEnvelope(await run(['notes', 'list', '--db', DB_PATH, '--json']))
    assertEq(env.ok, true, 'ok')
    assertEq(env.data.total, 0, 'no notes yet')
  })

  await test('notes config --set round-trips and rejects unknown keys', async () => {
    const set = parseEnvelope(
      await run(['notes', 'config', '--db', DB_PATH, '--set', `note_local_folder=${NOTE_DIR}`, '--json'])
    )
    assertEq(set.ok, true, 'set ok')

    const got = parseEnvelope(await run(['notes', 'config', '--db', DB_PATH, '--json']))
    assertEq(got.data.settings.note_local_folder, NOTE_DIR, 'folder persisted')

    const bad = await run(['notes', 'config', '--db', DB_PATH, '--set', 'evil=1', '--json'])
    assertEq(bad.code, 2, 'usage exit code')
    assertEq(parseEnvelope(bad).error.code, 'USAGE', 'usage error')

    const badValue = await run([
      'notes', 'config', '--db', DB_PATH, '--set', 'note_default_format=nope', '--json'
    ])
    assertEq(badValue.code, 2, 'unknown format is a usage error')

    const badBool = await run([
      'notes', 'config', '--db', DB_PATH, '--set', 'note_git_auto_push=1', '--json'
    ])
    assertEq(badBool.code, 2, 'boolean key wants true|false')
    assertEq(parseEnvelope(badBool).error.code, 'USAGE', 'boolean usage error')

    const tilde = await run([
      'notes', 'config', '--db', DB_PATH, '--set', 'note_local_folder=~/notes-tilde', '--json'
    ])
    assertEq(tilde.code, 0, 'tilde set accepted')
    const tildeGot = parseEnvelope(await run(['notes', 'config', '--db', DB_PATH, '--json']))
    assertEq(
      tildeGot.data.settings.note_local_folder,
      require('os').homedir() + '/notes-tilde',
      'tilde expanded to the home dir'
    )
    // Restore the temp folder so later generate tests never write into $HOME.
    await run(['notes', 'config', '--db', DB_PATH, '--set', `note_local_folder=${NOTE_DIR}`, '--json'])
  })

  await test('notes generate without a configured folder fails as usage with a hint', async () => {
    const clear = await run(['notes', 'config', '--db', DB_PATH, '--set', 'note_local_folder=', '--json'])
    assertEq(clear.code, 0, 'clearing the folder is accepted')
    try {
      const conv = await withOpenDb(() => database.getConversationByVendorId('doubao', 'd1'))
      const r = await run(['notes', 'generate', '--db', DB_PATH, '--ids', conv.id, '--json'])
      assertEq(r.code, 2, 'missing folder exits as usage error')
      const env = parseEnvelope(r)
      assertEq(env.error.code, 'USAGE', 'usage code')
      assert(
        env.error.message.includes('note folder not set'),
        `friendly hint in message, got: ${env.error.message}`
      )
    } finally {
      await run(['notes', 'config', '--db', DB_PATH, '--set', `note_local_folder=${NOTE_DIR}`, '--json'])
    }
  })

  await test('notes generate --ids writes a note, records it, and lists it', async () => {
    const realFetch = global.fetch
    global.fetch = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: NOTE_MANIFEST } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    try {
      await withOpenDb(() => {
        database.setSetting('ai_provider', 'deepseek')
        database.setSetting('ai_credentials', JSON.stringify({ deepseek: { apiKey: 'sk-cli-test', baseUrl: '', model: '' } }))
        database.setSetting('note_subdir_by_topic', 'false')
        database.setSetting('note_git_auto_push', 'false')
      })

      const conv = await withOpenDb(() => database.getConversationByVendorId('doubao', 'd1'))
      const gen = parseEnvelope(
        await run(['notes', 'generate', '--db', DB_PATH, '--ids', conv.id, '--json'])
      )
      assertEq(gen.ok, true, 'generate ok')
      assertEq(gen.data.written.length, 1, 'one file written')
      assert(fs.existsSync(gen.data.written[0]), 'file on disk')
      assert(gen.data.noteId > 0, 'noteId recorded')
      assertEq(gen.data.git.skipped, true, 'git skipped when auto push is off')

      const list = parseEnvelope(await run(['notes', 'list', '--db', DB_PATH, '--json']))
      assertEq(list.data.total, 1, 'one history row')
      assertEq(list.data.items[0].title, 'CLI 测试笔记', 'title from the manifest')
      assertEq(list.data.items[0].rel_paths.length, 1, 'rel path stored')
      assertEq(list.data.items[0].source_conversation_ids[0], conv.id, 'source conversation stored')
    } finally {
      global.fetch = realFetch
    }
  })

  await test('notes generate reports partial failure: ok=false + exit 1', async () => {
    const realFetch = global.fetch
    global.fetch = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: NOTE_MANIFEST } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    try {
      const conv = await withOpenDb(() => database.getConversationByVendorId('doubao', 'd1'))
      const raw = await run(['notes', 'generate', '--db', DB_PATH, '--ids', `${conv.id},ghost-id`, '--json'])
      assertEq(raw.code, 1, 'partial failure exits 1')
      const env = parseEnvelope(raw)
      assertEq(env.ok, false, 'partial failure is not ok')
      assertEq(env.error.code, 'IO', 'IO failure code')
      assert(
        env.data.written.length === 1 && env.data.errors.some((e) => e.startsWith('CONVERSATION_NOT_FOUND')),
        'data still emitted with the error listed'
      )
    } finally {
      global.fetch = realFetch
    }
  })

  await test('notes generate without --ids / with --out is a usage error', async () => {
    const noIds = await run(['notes', 'generate', '--db', DB_PATH, '--json'])
    assertEq(noIds.code, 2, 'missing --ids is a usage error')
    assertEq(parseEnvelope(noIds).error.code, 'USAGE', 'usage code')

    // Phase 2: brief/folder are supported now, so only an unknown format is a usage error.
    const badFormat = await run([
      'notes', 'generate', '--db', DB_PATH, '--ids', 'x', '--format', 'markdown', '--json'
    ])
    assertEq(badFormat.code, 2, 'unknown format is a usage error')
  })

  await test('notes generate --out overrides the configured folder', async () => {
    const realFetch = global.fetch
    const override = path.join(TMP_ROOT, 'notes-override')
    global.fetch = async () =>
      new Response(JSON.stringify({ choices: [{ message: { content: NOTE_MANIFEST } }] }), {
        status: 200,
        headers: { 'Content-Type': 'application/json' }
      })
    try {
      const conv = await withOpenDb(() => database.getConversationByVendorId('doubao', 'd1'))
      const gen = parseEnvelope(
        await run([
          'notes', 'generate', '--db', DB_PATH, '--ids', conv.id, '--out', override, '--json'
        ])
      )
      assertEq(gen.ok, true, 'generate ok')
      assert(gen.data.written[0].startsWith(override), 'written under --out')
      assert(fs.existsSync(gen.data.written[0]), 'file on disk')

      // --out is per-run only: the persisted note_local_folder must be untouched.
      const cfg = parseEnvelope(await run(['notes', 'config', '--db', DB_PATH, '--json']))
      assertEq(
        cfg.data.settings.note_local_folder,
        NOTE_DIR,
        '--out does not persist into note_local_folder'
      )
    } finally {
      global.fetch = realFetch
    }
  })

  await test('unknown notes action is a usage error', async () => {
    const r = await run(['notes', 'bogus', '--db', DB_PATH, '--json'])
    assertEq(r.code, 2, 'exit code')
    assertEq(parseEnvelope(r).error.code, 'USAGE', 'usage error')
  })

  // Plan §4.1 artifact contract: skill.ts resolves `join(__dirname, 'skills', …)`
  // and the bundle's __dirname is out/cli — a bundle without the copied markdown
  // snapshot fails every `notes generate` at runtime (source-level tests cannot
  // catch this because they load src via esbuild-register).
  await test('cli bundle ships the skill markdown snapshot next to it (§4.1)', async () => {
    const { spawnSync } = require('child_process')
    const root = path.join(__dirname, '..')
    // Start clean: rebuilding over a stale out/cli would let a missing skills
    // copy pass, because the stale artifacts mask the regression.
    fs.rmSync(path.join(root, 'out', 'cli'), { recursive: true, force: true })
    const res = spawnSync(process.execPath, [path.join(root, 'scripts', 'build-cli.mjs')], {
      cwd: root,
      encoding: 'utf-8',
      env: { ...process.env, ELECTRON_RUN_AS_NODE: '1' }
    })
    if (res.status !== 0) {
      throw new Error(`build-cli failed: ${(res.stderr || '').slice(-400)}`)
    }
    for (const rel of [
      path.join('out', 'cli', 'douxia-cli.js'),
      path.join('out', 'cli', 'skills', 'create-knowledge-doc', 'SKILL.md'),
      path.join('out', 'cli', 'skills', 'create-knowledge-doc', 'references', 'single-doc-format.md')
    ]) {
      assert(fs.existsSync(path.join(root, rel)), `missing bundle artifact: ${rel}`)
    }
  })

  console.log('\n--- headless import (fake page) ---')

  function fakePage(handlers) {
    const state = { url: '' }
    return {
      goto: async (url) => { state.url = url },
      settle: async () => {},
      evaluate: async (expr) => {
        for (const h of handlers) {
          if (expr.includes(h.match)) {
            return typeof h.value === 'function' ? h.value(state) : h.value
          }
        }
        return null
      },
      close: async () => {}
    }
  }

  await test('runVendorImport imports conversations + doubao groups', async () => {
    const spec = await loadVendorSpec('doubao')
    const convs = {
      c1: { title: '会话一', messages: [{ role: 'user', content: 'q1' }, { role: 'assistant', content: 'a1' }] },
      c2: { title: '会话二', messages: [{ role: 'user', content: 'q2' }, { role: 'assistant', content: 'a2' }] }
    }
    const handlers = [
      { match: 'scrollAndScrapeSidebar', value: { items: [{ id: 'c1', title: '会话一' }, { id: 'c2', title: '会话二' }] } },
      { match: 'scrapeProjectGroups', value: [{ name: 'AI项目', ids: ['c1'] }] },
      {
        match: 'scrapeCurrentConversation',
        value: (state) => {
          const id = Object.keys(convs).find((k) => state.url.includes(`/chat/${k}`))
          return id ? convs[id] : null
        }
      }
    ]
    const { result, c1, c2 } = await withOpenDb(async () => {
      const result = await runVendorImport(spec, { groups: true, settleMs: 0, retries: 0, captureBundle: null }, async () => fakePage(handlers))
      return {
        result,
        c1: database.getConversationByVendorId('doubao', 'c1'),
        c2: database.getConversationByVendorId('doubao', 'c2')
      }
    })
    assertEq(result.discovered, 2, 'discovered')
    assertEq(result.imported, 2, 'imported')
    assertEq(result.failed.length, 0, 'failed')
    assert(result.groupNames.includes('AI项目'), 'group names')
    assertEq(result.groupsApplied, 1, 'groups applied (c1 only)')

    assertEq(c1.message_count, 2, 'c1 messages')
    assertEq(c1.group_name, 'AI项目', 'c1 group')
    assertEq(c2.group_name, null, 'c2 ungrouped')
    assert(c2.message_count > 0, 'c2 messages')
  })

  await test('re-import with empty scrape skips (never overwrites messages)', async () => {
    const spec = await loadVendorSpec('doubao')
    const handlers = [
      { match: 'scrollAndScrapeSidebar', value: { items: [{ id: 'c1', title: '会话一' }, { id: 'c2', title: '会话二' }] } },
      { match: 'scrapeProjectGroups', value: [] },
      { match: 'scrapeCurrentConversation', value: { title: '会话一', messages: [] } }
    ]
    const { result, c1 } = await withOpenDb(async () => {
      const result = await runVendorImport(spec, { groups: true, settleMs: 0, retries: 0, captureBundle: null }, async () => fakePage(handlers))
      return { result, c1: database.getConversationByVendorId('doubao', 'c1') }
    })
    assertEq(result.imported, 0, 'nothing imported')
    assertEq(result.skipped, 2, 'both skipped')
    assertEq(c1.message_count, 2, 'messages preserved')
    // doubao group mapping: unseen ids are left alone when the group list is empty
    assertEq(c1.group_name, 'AI项目', 'group preserved on empty group capture')
  })

  await test('empty sidebar -> SCRAPE error', async () => {
    const spec = await loadVendorSpec('deepseek')
    const handlers = [{ match: 'scrapeSidebarConversations', value: [] }]
    let caught = null
    try {
      await withOpenDb(() =>
        runVendorImport(spec, { groups: false, settleMs: 0, retries: 0, captureBundle: null }, async () => fakePage(handlers))
      )
    } catch (err) {
      caught = err
    }
    assert(caught, 'expected a throw')
    assertEq(caught.code, 'SCRAPE', 'error code')
    assert(caught.message.includes('douxia auth login'), 'actionable message')
  })

  await test('yuanbao inline groups map start/count ranges', async () => {
    const spec = await loadVendorSpec('yuanbao')
    const convs = {
      c3: { title: '会话三', messages: [{ role: 'user', content: 'q3' }] },
      c4: { title: '会话四', messages: [{ role: 'user', content: 'q4' }] },
      c5: { title: '会话五', messages: [{ role: 'user', content: 'q5' }] }
    }
    const handlers = [
      {
        match: 'scrollAndScrapeSidebar',
        value: {
          items: [{ id: 'c3', title: '会话三' }, { id: 'c4', title: '会话四' }, { id: 'c5', title: '会话五' }],
          projectGroups: [{ name: 'ClaudeCode', start: 0, count: 2 }]
        }
      },
      {
        match: 'scrapeCurrentConversation',
        value: (state) => {
          const id = Object.keys(convs).find((k) => state.url.includes(k))
          return id ? convs[id] : null
        }
      }
    ]
    const { result, c3, c4, c5 } = await withOpenDb(async () => {
      const result = await runVendorImport(spec, { groups: true, settleMs: 0, retries: 0, captureBundle: null }, async () => fakePage(handlers))
      return {
        result,
        c3: database.getConversationByVendorId('yuanbao', 'c3'),
        c4: database.getConversationByVendorId('yuanbao', 'c4'),
        c5: database.getConversationByVendorId('yuanbao', 'c5')
      }
    })
    assertEq(result.imported, 3, 'imported')
    assertEq(c3.group_name, 'ClaudeCode', 'c3 grouped')
    assertEq(c4.group_name, 'ClaudeCode', 'c4 grouped')
    assertEq(c5.group_name, null, 'c5 ungrouped')
  })

  await test('doubao overlapping groups: first group wins', async () => {
    const spec = await loadVendorSpec('doubao')
    const convs = {
      c6: { title: '会话六', messages: [{ role: 'user', content: 'q6' }] },
      c7: { title: '会话七', messages: [{ role: 'user', content: 'q7' }] }
    }
    const handlers = [
      { match: 'scrollAndScrapeSidebar', value: { items: [{ id: 'c6', title: '会话六' }, { id: 'c7', title: '会话七' }] } },
      // c6 appears in BOTH groups — the first seen group must win (ipc.ts semantics)
      { match: 'scrapeProjectGroups', value: [{ name: '组A', ids: ['c6'] }, { name: '组B', ids: ['c6', 'c7'] }] },
      {
        match: 'scrapeCurrentConversation',
        value: (state) => {
          const id = Object.keys(convs).find((k) => state.url.includes(`/chat/${k}`))
          return id ? convs[id] : null
        }
      }
    ]
    const { c6, c7 } = await withOpenDb(async () => {
      await runVendorImport(spec, { groups: true, settleMs: 0, retries: 0, captureBundle: null }, async () => fakePage(handlers))
      return {
        c6: database.getConversationByVendorId('doubao', 'c6'),
        c7: database.getConversationByVendorId('doubao', 'c7')
      }
    })
    assertEq(c6.group_name, '组A', 'overlapping id keeps first group')
    assertEq(c7.group_name, '组B', 'non-overlapping id maps to second group')
  })

  await test('doubao group capture failure is best-effort (import continues)', async () => {
    const spec = await loadVendorSpec('doubao')
    const convs = {
      c8: { title: '会话八', messages: [{ role: 'user', content: 'q8' }] }
    }
    const handlers = [
      { match: 'scrollAndScrapeSidebar', value: { items: [{ id: 'c8', title: '会话八' }] } },
      {
        match: 'scrapeCurrentConversation',
        value: (state) => {
          const id = Object.keys(convs).find((k) => state.url.includes(`/chat/${k}`))
          return id ? convs[id] : null
        }
      }
    ]
    const page = fakePage(handlers)
    const baseEvaluate = page.evaluate
    page.evaluate = async (expr) => {
      if (expr.includes('scrapeProjectGroups')) throw new Error('DOM changed')
      return baseEvaluate(expr)
    }
    const { result, c8 } = await withOpenDb(async () => {
      const result = await runVendorImport(spec, { groups: true, settleMs: 0, retries: 0, captureBundle: null }, async () => page)
      return { result, c8: database.getConversationByVendorId('doubao', 'c8') }
    })
    assertEq(result.imported, 1, 'import still succeeds')
    assertEq(result.groupsApplied, 0, 'no groups applied')
    assertEq(c8.group_name, null, 'conversation stored ungrouped')
  })

  await test('yuanbao overlapping ranges: later range wins', async () => {
    const spec = await loadVendorSpec('yuanbao')
    const convs = {
      o1: { title: '元宝一', messages: [{ role: 'user', content: 'qo1' }] },
      o2: { title: '元宝二', messages: [{ role: 'user', content: 'qo2' }] },
      o3: { title: '元宝三', messages: [{ role: 'user', content: 'qo3' }] }
    }
    const handlers = [
      {
        match: 'scrollAndScrapeSidebar',
        value: {
          items: [{ id: 'o1', title: '元宝一' }, { id: 'o2', title: '元宝二' }, { id: 'o3', title: '元宝三' }],
          projectGroups: [
            { name: 'G1', start: 0, count: 2 },
            { name: 'G2', start: 1, count: 2 }
          ]
        }
      },
      {
        match: 'scrapeCurrentConversation',
        value: (state) => {
          const id = Object.keys(convs).find((k) => state.url.includes(k))
          return id ? convs[id] : null
        }
      }
    ]
    const { o1, o2, o3 } = await withOpenDb(async () => {
      await runVendorImport(spec, { groups: true, settleMs: 0, retries: 0, captureBundle: null }, async () => fakePage(handlers))
      return {
        o1: database.getConversationByVendorId('yuanbao', 'o1'),
        o2: database.getConversationByVendorId('yuanbao', 'o2'),
        o3: database.getConversationByVendorId('yuanbao', 'o3')
      }
    })
    assertEq(o1.group_name, 'G1', 'first range only')
    assertEq(o2.group_name, 'G2', 'overlapped item: later range wins')
    assertEq(o3.group_name, 'G2', 'second range only')
  })

  await test('--limit scopes the titles stage (no rows beyond the limit)', async () => {
    const spec = await loadVendorSpec('doubao')
    const convs = {
      l1: { title: '限额一', messages: [{ role: 'user', content: 'ql1' }] },
      l2: { title: '限额二', messages: [{ role: 'user', content: 'ql2' }] },
      l3: { title: '限额三', messages: [{ role: 'user', content: 'ql3' }] }
    }
    const handlers = [
      {
        match: 'scrollAndScrapeSidebar',
        value: { items: [{ id: 'l1', title: '限额一' }, { id: 'l2', title: '限额二' }, { id: 'l3', title: '限额三' }] }
      },
      { match: 'scrapeProjectGroups', value: [] },
      {
        match: 'scrapeCurrentConversation',
        value: (state) => {
          const id = Object.keys(convs).find((k) => state.url.includes(`/chat/${k}`))
          return id ? convs[id] : null
        }
      }
    ]
    const { result, l1, l2, l3 } = await withOpenDb(async () => {
      const result = await runVendorImport(spec, { limit: 1, groups: false, settleMs: 0, retries: 0, captureBundle: null }, async () => fakePage(handlers))
      return {
        result,
        l1: database.getConversationByVendorId('doubao', 'l1'),
        l2: database.getConversationByVendorId('doubao', 'l2'),
        l3: database.getConversationByVendorId('doubao', 'l3')
      }
    })
    assertEq(result.discovered, 3, 'discovered counts the whole sidebar')
    assertEq(result.imported, 1, 'only one imported')
    assert(!!l1, 'l1 imported')
    assert(!l2, 'no title-only row for l2 beyond limit')
    assert(!l3, 'no title-only row for l3 beyond limit')
  })

  await test('per-conversation scrape failure lands in result.failed', async () => {
    const spec = await loadVendorSpec('doubao')
    const convs = {
      p1: { title: '好会话', messages: [{ role: 'user', content: 'qp1' }] }
    }
    const handlers = [
      { match: 'scrollAndScrapeSidebar', value: { items: [{ id: 'p1', title: '好会话' }, { id: 'p2', title: '坏会话' }] } },
      { match: 'scrapeProjectGroups', value: [] },
      {
        match: 'scrapeCurrentConversation',
        value: (state) => (state.url.includes('/chat/p1') ? convs.p1 : null)
      }
    ]
    const page = fakePage(handlers)
    const baseGoto = page.goto
    page.goto = async (url) => {
      if (String(url).includes('/chat/p2')) throw new Error('navigation failed')
      return baseGoto(url)
    }
    const result = await withOpenDb(() =>
      runVendorImport(spec, { groups: false, settleMs: 0, retries: 0, captureBundle: null }, async () => page)
    )
    assertEq(result.imported, 1, 'p1 imported')
    assertEq(result.failed.length, 1, 'p2 failed')
    assertEq(result.failed[0].id, 'p2', 'failed id')
    assert(result.failed[0].reason.includes('navigation failed'), 'failure reason captured')
  })

  await test('re-import never resurrects soft-deleted rows', async () => {
    const spec = await loadVendorSpec('doubao')
    const d1 = await withOpenDb(() => {
      const row = database.getConversationByVendorId('doubao', 'd1')
      database.batchUpdateStatus([row.id], 'deleted')
      return database.getConversationByVendorId('doubao', 'd1')
    })
    assertEq(d1.status, 'deleted', 'precondition: soft-deleted')

    const handlers = [
      { match: 'scrollAndScrapeSidebar', value: { items: [{ id: 'd1', title: '豆包：Rust 学习路线' }] } },
      { match: 'scrapeProjectGroups', value: [] },
      { match: 'scrapeCurrentConversation', value: { title: '豆包：Rust 学习路线', messages: [{ role: 'user', content: '如何学习 Rust' }] } }
    ]
    const after = await withOpenDb(async () => {
      await runVendorImport(spec, { groups: true, settleMs: 0, retries: 0, captureBundle: null }, async () => fakePage(handlers))
      return database.getConversationByVendorId('doubao', 'd1')
    })
    assertEq(after.status, 'deleted', 'status preserved — no resurrection')
  })

  console.log('\n--- usage validation (runCli) ---')

  await test('import --storage-state with multiple vendors -> usage error', async () => {
    const r = await run(['import', '--vendor', 'all', '--storage-state', path.join(TMP_ROOT, 'x.json'), '--db', DB_PATH, '--json'])
    assertEq(r.code, 2, 'exit code')
    assertEq(parseEnvelope(r).error.code, 'USAGE', 'error code')
  })

  await test('cleanup --purge-deleted with --expire -> usage error', async () => {
    const r = await run(['cleanup', '--db', DB_PATH, '--purge-deleted', '--expire', '30', '--json'])
    assertEq(r.code, 2, 'exit code')
    assertEq(parseEnvelope(r).error.code, 'USAGE', 'error code')
  })

  await test('list rejects unknown --vendor / --status', async () => {
    const badVendor = await run(['list', '--db', DB_PATH, '--vendor', 'bogus', '--json'])
    assertEq(badVendor.code, 2, 'vendor exit code')
    assertEq(parseEnvelope(badVendor).error.code, 'USAGE', 'vendor error code')
    const badStatus = await run(['list', '--db', DB_PATH, '--status', 'bogus', '--json'])
    assertEq(badStatus.code, 2, 'status exit code')
    assertEq(parseEnvelope(badStatus).error.code, 'USAGE', 'status error code')
  })

  console.log('\n--- registry & auth isolation ---')

  await test('auth status --json iterates the full vendor registry', async () => {
    const r = await run(['auth', 'status', '--json'])
    assertEq(r.code, 0, 'exit code')
    const env = parseEnvelope(r)
    assertEq(env.ok, true, 'ok')
    const names = env.data.items.map((i) => i.vendor).sort()
    assertEq(names.join(','), 'deepseek,doubao,gpt,yuanbao', 'all registered vendors present')
  })

  await test('import with missing auth state -> AUTH failure, exit 1', async () => {
    const missingState = path.join(TMP_ROOT, 'no-such-state.json')
    const r = await run([
      'import', '--vendor', 'doubao', '--storage-state', missingState,
      '--db', DB_PATH, '--json'
    ])
    assertEq(r.code, 1, 'exit code')
    const env = parseEnvelope(r)
    assertEq(env.ok, false, 'ok')
    assertEq(env.data.results.length, 1, 'one vendor outcome')
    assertEq(env.data.results[0].code, 'AUTH', 'auth failure code')
    assert(String(env.data.results[0].error).includes('auth login'), 'actionable error')
  })

  await test('validMessages keeps attachments as link rows and image-only messages (TODO-001 x CLI)', async () => {
    const { validMessages } = require('../src/cli/headless')
    const msgs = validMessages([
      { role: 'user', content: 'hi', attachments: [
        // scrapers classify http(s) as source 'local' — CLI must demote to 'link'
        { url: 'https://cdn.example/a.png', type: 'image', source: 'local' },
        { url: 'https://cdn.example/bad.svg', type: 'svg', source: 'local' },
        { url: 'https://cdn.example/no-src', type: 'image', source: 'weird' },
        { url: '', type: 'image', source: 'link' }
      ] },
      { role: 'assistant', content: '', attachments: [
        { url: 'https://cdn.example/v.mp4', type: 'video', source: 'local' }
      ] },
      { role: 'nonsense', content: 'x', attachments: [{ url: 'https://cdn.example/z.png', type: 'image', source: 'local' }] },
      { role: 'user', content: 'no media' }
    ])
    assertEq(msgs.length, 3, 'malformed role dropped, rest kept')
    assertEq(msgs[0].attachments.length, 1, 'only well-formed candidates kept')
    assertEq(msgs[0].attachments[0].url, 'https://cdn.example/a.png', 'valid candidate preserved')
    assertEq(msgs[0].attachments[0].source, 'link', 'http(s) without local_path demoted to link (GUI-renderable)')
    assertEq(msgs[0].attachments[0].local_path, null, 'no download in headless: local_path null')
    assertEq(msgs[1].content, '', 'image-only message keeps empty content')
    assertEq(msgs[1].attachments[0].type, 'video', 'image-only message survives with its attachment')
    assertEq(msgs[1].attachments[0].source, 'link', 'video row demoted to link too')
    assert(!msgs[2].attachments, 'message without media stays attachment-free')
  })

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`)
  if (failures.length > 0) {
    console.log('Failures:')
    failures.forEach((f) => console.log(`  - ${f}`))
  }

  try { fs.rmSync(TMP_ROOT, { recursive: true, force: true }) } catch {}
  app.exit(failed > 0 ? 1 : 0)
})
