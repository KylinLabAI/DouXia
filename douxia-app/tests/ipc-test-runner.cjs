// IPC handler tests — runs via: npx electron tests/ipc-test-runner.cjs
// Tests IPC handlers by calling them directly (no renderer process needed).
// The license gate is fail-closed for provisioned builds (plan T3); these
// harness runs use fresh DBs with no license cache, so run in the e2e mode
// where the gate is fail-open (same convention as playwright.config.ts).
process.env.DOUXIA_E2E = '1'
const { app, ipcMain } = require('electron')
const osMod = require('os')
const fsMod = require('fs')
const pathMod = require('path')

// TODO-007: the skill-sync suite writes into `app.getPath('userData')`, so pin
// it to a scratch dir — a developer machine's real app data must never be
// touched. notes/skill.ts resolves userData on every read, so this applies to
// the whole run without racing module load.
const TEST_USER_DATA = fsMod.mkdtempSync(pathMod.join(osMod.tmpdir(), 'douxia-ipc-userdata-'))
app.setPath('userData', TEST_USER_DATA)

app.disableHardwareAcceleration()
app.on('ready', async () => {
  const path = require('path')
  const fs = require('fs')

  // Transpile TS on the fly
  require('esbuild-register/dist/node').register()

  const {
    initDatabase,
    closeDatabase,
    upsertConversation,
    getSetting,
    setSetting,
    createTag,
    listTags,
    getConversation,
    listKnowledgeCards,
    getDbStats
  } = require('../src/main/database')

  const { registerIpcHandlers } = require('../src/main/ipc')

  const TEST_DB = path.join(__dirname, 'test-ipc.db')
  let passed = 0
  let failed = 0
  const failures = []

  function cleanup() {
    try { closeDatabase() } catch {}
    for (const ext of ['', '-wal', '-shm']) {
      const f = TEST_DB + ext
      if (fs.existsSync(f)) fs.unlinkSync(f)
    }
    // Remove all IPC handlers to allow re-registration
    ipcMain.removeAllListeners()
  }

  // Helper to simulate IPC invoke (call the handler directly)
  async function invokeHandler(channel, ...args) {
    const handlers = ipcMain._invokeHandlers || new Map()
    const handler = handlers.get(channel)
    if (!handler) throw new Error(`No handler registered for ${channel}`)
    // Simulate event object
    const event = { sender: null }
    return handler(event, ...args)
  }

  // Patch ipcMain.handle to capture handlers
  const origHandle = ipcMain.handle.bind(ipcMain)
  ipcMain._invokeHandlers = new Map()
  ipcMain.handle = function(channel, handler) {
    ipcMain._invokeHandlers.set(channel, handler)
    try { origHandle(channel, handler) } catch {}
  }

  // The zhixia stand-in is a POSIX .mjs script spawned directly; Windows
  // cannot exec it (EFTYPE), matching tests/zhixia.test.ts POSIX-only scope.
  const POSIX_STANDIN_TESTS = new Set([
    'settings:get-ai-profiles seeds a profile from the legacy setup and stages its key',
    'settings:save-ai-profile validates capability fields and stages a new key',
    'settings:test-ai-connection runs a real one-turn probe through the CLI',
    'settings:zhixia-discover returns agents; a failed probe maps to a fixed message',
    'notes:preview returns the manifest without writing to disk',
    'notes:generate happy path writes a markdown file via stubbed AI',
    'notes:list / regenerate / delete-record round-trip (Phase 3)',
    'notes:regenerate overwrites the original file when the model renames it (TODO-013)',
    'notes:generate streams notes:on-progress phases to the main window (§12.4)'
  ])

  async function test(name, fn) {
    if (process.platform === 'win32' && POSIX_STANDIN_TESTS.has(name)) {
      console.log(`  ⊘ ${name} (POSIX zhixia stand-in)`)
      return
    }
    cleanup()
    initDatabase(TEST_DB)
    // Set up global stubs
    global.__vendorViews = new Map()
    global.__mainWindow = null
    global.__getOrCreateVendorView = () => null
    registerIpcHandlers()
    try {
      await fn()
      console.log(`  ✓ ${name}`)
      passed++
    } catch (err) {
      console.log(`  ✗ ${name}: ${err.message}`)
      if (process.env.IPC_TEST_STACK) console.log(err.stack)
      failed++
      failures.push(`${name}: ${err.message}`)
    }
    cleanup()
  }

  function assertEqual(actual, expected, msg) {
    if (actual !== expected) {
      throw new Error(`${msg}: expected ${JSON.stringify(expected)}, got ${JSON.stringify(actual)}`)
    }
  }

  console.log('\n=== IPC Handler Tests ===\n')

  // --- App info handlers ---
  console.log('--- app handlers ---')

  await test('app:getVersion returns { version, commit } (TODO-018)', async () => {
    const res = await invokeHandler('app:getVersion')
    assertEqual(res.success, true, 'success envelope')
    // The version is a pass-through of Electron's app.getVersion(). Under this
    // source-level runner the app path is tests/, so it resolves Electron's own
    // version — the envelope and the commit seam are what this test pins here;
    // the built-app E2E asserts the real 1.0.3.
    assertEqual(res.data.version, app.getVersion(), 'version passthrough')
    assertEqual(typeof res.data.commit, 'string', 'commit string')
    // The vite `define` is not applied when transpiling sources on the fly, so
    // the SHA must have fallen back to the env seam / 'unknown' — never a
    // stale hardcoded value.
    assertEqual(
      res.data.commit,
      process.env.DOUXIA_GIT_COMMIT ?? 'unknown',
      'commit comes from the build-time injection seam'
    )
  })

  // --- Settings handlers ---
  console.log('--- settings handlers ---')

  await test('settings:set and settings:get', async () => {
    const setResult = await invokeHandler('settings:set', 'test_key', 'test_value')
    assertEqual(setResult.success, true, 'set success')
    const getResult = await invokeHandler('settings:get', 'test_key')
    assertEqual(getResult.success, true, 'get success')
    assertEqual(getResult.data, 'test_value', 'value')
  })

  await test('settings:get-all returns all settings', async () => {
    setSetting('key_a', 'val_a')
    setSetting('key_b', 'val_b')
    const result = await invokeHandler('settings:get-all')
    assertEqual(result.success, true, 'success')
    assertEqual(result.data.key_a, 'val_a', 'key_a')
    assertEqual(result.data.key_b, 'val_b', 'key_b')
  })

  // --- AI profile handlers (TODO-043) ---
  console.log('\n--- AI profile handlers ---')

  // Stand-in zhixia binary (never a real CLI/model): records argv/stdin to a
  // JSON file and exits per FAKE_MODE. The app resolves it through the strict
  // DOUXIA_ZHIXIA_CLI override; production resolves zhixia by name on PATH.
  const FAKE_DIR = fs.mkdtempSync(path.join(osMod.tmpdir(), 'douxia-ipc-zhixia-'))
  const FAKE_BIN = path.join(FAKE_DIR, 'zhixia-standin.mjs')
  const FAKE_RECORD = path.join(FAKE_DIR, 'record.json')
  fs.writeFileSync(
    FAKE_BIN,
    `#!/usr/bin/env node
import { readFileSync, appendFileSync } from 'fs'
const args = process.argv.slice(2)
let input = ''
try { input = readFileSync(0, 'utf8') } catch { input = '' }
if (process.env.FAKE_RECORD_FILE) appendFileSync(process.env.FAKE_RECORD_FILE, JSON.stringify({ argv: args, stdin: input }) + '\\n')
const mode = process.env.FAKE_MODE || 'ok'
if (args.includes('--list-tools')) {
  console.log(JSON.stringify([{ tool: 'zhixia', available: true, compatible: true, version: 'ipc', reason: '' }]))
  process.exit(0)
}
if (args.includes('--secret-set')) process.exit(mode === 'secretfail' ? 1 : 0)
if (args.includes('--prompt-stdin')) {
  if (process.env.FAKE_CONTENT_FILE) {
    const c = readFileSync(process.env.FAKE_CONTENT_FILE, 'utf8')
    console.log(JSON.stringify({ schema_version: 1, type: 'run_start', run_id: 'r' }))
    console.log(JSON.stringify({ schema_version: 1, type: 'assistant_delta', text: c }))
    console.log(JSON.stringify({ schema_version: 1, type: 'result', status: 'ok', turns: 1 }))
    process.exit(0)
  }
  if (mode === 'timeout') process.exit(124)
  console.log(JSON.stringify({ schema_version: 1, type: 'result', status: 'ok', turns: 1 }))
  process.exit(0)
}
process.exit(0)
`,
    'utf8'
  )
  fs.chmodSync(FAKE_BIN, 0o755)
  process.env.DOUXIA_ZHIXIA_CLI = FAKE_BIN
  process.env.FAKE_RECORD_FILE = FAKE_RECORD

  const readFakeRecords = () => {
    try {
      return fs.readFileSync(FAKE_RECORD, 'utf8').trim().split('\n').filter(Boolean).map((l) => JSON.parse(l))
    } catch {
      return []
    }
  }

  // Stub the AI answer at the binary boundary: the content is delivered as the
  // stand-in's assistant_delta text (stdin in, stdout out) — the full runner
  // path stays exercised, no raw-HTTP seam is needed (TODO-044).
  const stubAiContent = (content) => {
    const file = path.join(FAKE_DIR, `content-${Date.now()}-${Math.random().toString(36).slice(2)}.txt`)
    fs.writeFileSync(file, content, 'utf8')
    process.env.FAKE_CONTENT_FILE = file
    return () => {
      delete process.env.FAKE_CONTENT_FILE
      try { fs.rmSync(file, { force: true }) } catch {}
    }
  }

  await test('settings:get-ai-profiles seeds a profile from the legacy setup and stages its key', async () => {
    // Legacy single-provider setup with a stored key.
    setSetting('ai_provider', 'deepseek')
    setSetting('ai_credentials', JSON.stringify({ deepseek: { apiKey: 'sk-legacy-ipc-1', baseUrl: 'https://ds.example.com/v1', model: 'ds-custom' } }))

    const r = await invokeHandler('settings:get-ai-profiles')
    assertEqual(r.success, true, 'profiles success')
    assertEqual(r.data.profiles.length, 1, 'one profile seeded')
    assertEqual(r.data.profiles[0].name, '默认', 'default profile name')
    assertEqual(r.data.profiles[0].agent, 'zhixia', 'built-in agent')
    assertEqual(r.data.profiles[0].useByok, true, 'built-in is BYOK')
    assertEqual(r.data.profiles[0].hasKey, true, 'key staged')
    assertEqual(r.data.activeProfile, '默认', 'active profile set')

    // The key traveled through stdin to --secret-set, never argv, and no API
    // key remains in DouXia's settings database after successful migration.
    const rec = readFakeRecords().find((x) => x.argv.includes('--secret-set'))
    if (!rec) throw new Error('--secret-set was not invoked through the CLI')
    if (rec.argv.join(' ').includes('sk-legacy-ipc-1')) throw new Error('secret leaked into argv')
    if (rec.stdin !== 'sk-legacy-ipc-1') throw new Error('secret was not delivered via stdin')
    if (!rec.argv.includes('--profile') || !rec.argv.includes('douxia')) {
      throw new Error('migrated key must be staged into DouXia\'s own CLI profile')
    }
    if (getSetting('ai_credentials') !== null) throw new Error('ai_credentials should be deleted after successful migration')
    if (JSON.stringify(r.data).includes('sk-legacy-ipc-1')) throw new Error('secret leaked into the IPC response')
  })

  await test('settings:save-ai-profile validates capability fields and stages a new key', async () => {
    // First, migrate so the profile store exists.
    await invokeHandler('settings:get-ai-profiles')
    const { deleteSetting } = require('../src/main/database')
    deleteSetting('ai_profiles')
    deleteSetting('ai_active_profile')

    // Built-in zhixia without a key is invalid (fresh store, no staged key).
    const r1 = await invokeHandler('settings:save-ai-profile', { name: 'A', agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://x', model: 'm' }, null)
    assertEqual(r1.success, false, 'builtin without key rejected')
    if (!r1.error.message.includes('API Key')) throw new Error('actionable message expected')

    // With a draft key it saves and stages through the CLI.
    const r2 = await invokeHandler('settings:save-ai-profile', { name: 'A', agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://x', model: 'm' }, 'sk-draft-9')
    assertEqual(r2.success, true, 'save with draft key')
    assertEqual(r2.data.profiles[0].hasKey, true, 'hasKey marker set')
    const rec = readFakeRecords().filter((x) => x.argv.includes('--secret-set')).pop()
    if (rec.stdin !== 'sk-draft-9') throw new Error('draft key not staged via stdin')

    // A second built-in profile with a NEW key must be refused until the
    // caller confirms the per-agent keystore overwrite (review R1 #1).
    const r2b = await invokeHandler('settings:save-ai-profile', { name: 'C', agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://x', model: 'm' }, 'sk-draft-10')
    assertEqual(r2b.success, false, 'overwrite without confirm refused')
    assertEqual(r2b.error.code, 'AI_PROFILE_KEY_OVERWRITE', 'overwrite confirm code')
    const r2c = await invokeHandler('settings:save-ai-profile', { name: 'C', agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://x', model: 'm' }, 'sk-draft-10', true)
    assertEqual(r2c.success, true, 'overwrite with confirm ok')
    if (r2c.data.profiles.find((p) => p.name === 'C').hasKey !== true) throw new Error('confirmed profile should carry hasKey')

    // Model-only external profile needs no key fields at all.
    const r3 = await invokeHandler('settings:save-ai-profile', { name: 'B', agent: 'claude', useByok: false, provider: '', baseUrl: '', model: 'opus' }, null)
    assertEqual(r3.success, true, 'model-only external saves without key')

    // Switch and delete maintain the active pointer.
    const r4 = await invokeHandler('settings:switch-ai-profile', 'B')
    assertEqual(r4.success, true, 'switch ok')
    assertEqual(r4.data.activeProfile, 'B', 'active switched')
    const r5 = await invokeHandler('settings:delete-ai-profile', 'B')
    assertEqual(r5.success, true, 'delete ok')
    const r5b = await invokeHandler('settings:delete-ai-profile', 'C')
    assertEqual(r5b.success, true, 'delete C ok')
    assertEqual(r5b.data.activeProfile, 'A', 'active falls back to first remaining')
    if (r5b.data.profiles.length !== 1) throw new Error('one profile should remain')
  })

  await test('settings:test-ai-connection runs a real one-turn probe through the CLI', async () => {
    const r = await invokeHandler('settings:test-ai-connection', { agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://x', model: 'm' }, 'sk-draft-test')
    assertEqual(r.success, true, 'handler ok')
    assertEqual(r.data.success, true, 'probe verdict success (stand-in emits a successful turn)')
    const rec = readFakeRecords().filter((x) => x.argv.includes('--prompt-stdin')).pop()
    if (!rec) throw new Error('probe did not spawn the CLI')
    if (rec.argv.join(' ').includes('Hi')) throw new Error('prompt must travel via stdin, never argv')
    if (rec.stdin !== 'Hi') throw new Error('probe prompt not delivered via stdin')
    if (!rec.argv.includes('--model-source')) throw new Error('BYOK probe should carry --model-source external')
    if (!rec.argv.includes('--output-format')) throw new Error('built-in probe should request stream-json')
    if (!rec.argv.includes('--profile') || !rec.argv.includes('douxia')) {
      throw new Error('probe must read the key from DouXia\'s own CLI profile')
    }
    const profileAdd = readFakeRecords().find((x) => x.argv[0] === 'profile' && x.argv[1] === 'add')
    if (!profileAdd) throw new Error('DouXia CLI profile was not prepared for the probe')
    if (!profileAdd.argv.includes('douxia')) throw new Error('profile add targeted the wrong name')
    if (readFakeRecords().some((x) => x.argv.includes('set-default') || x.argv[1] === 'remove')) {
      throw new Error('DouXia must not change or remove another CLI profile')
    }
    // The verdict copy stays fixed; diagnostics never cross the bridge.
    if (!r.data.message) throw new Error('fixed copy expected')
  })

  await test('settings:zhixia-discover returns agents; a failed probe maps to a fixed message', async () => {
    const r = await invokeHandler('settings:zhixia-discover')
    assertEqual(r.success, true, 'discover ok')
    assertEqual(r.data.ok, true, 'discovery ok')
    if (r.data.agents.length < 1) throw new Error('agent list from stand-in expected')

    process.env.FAKE_MODE = 'timeout'
    const r2 = await invokeHandler('settings:test-ai-connection', { agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://x', model: 'm' })
    assertEqual(r2.data.success, false, 'timeout probe fails')
    if (!r2.data.message.includes('超时')) throw new Error('timeout message expected')
    process.env.FAKE_MODE = undefined
  })

  // --- Vendor handlers ---
  console.log('\n--- vendor handlers ---')

  await test('vendor:list returns vendor info', async () => {
    const result = await invokeHandler('vendor:list')
    assertEqual(result.success, true, 'success')
    if (!Array.isArray(result.data)) throw new Error('data should be array')
    if (result.data.length < 1) throw new Error('should have at least 1 vendor')
    const doubao = result.data.find(v => v.name === 'doubao')
    if (!doubao) throw new Error('should include doubao vendor')
    if (!doubao.displayName) throw new Error('should have displayName')
  })

  await test('vendor:set-enabled works', async () => {
    const result = await invokeHandler('vendor:set-enabled', 'doubao', false)
    assertEqual(result.success, true, 'success')
    assertEqual(result.data.enabled, false, 'enabled')
    // Verify persisted
    assertEqual(getSetting('vendor_enabled_doubao'), 'false', 'setting stored')
  })

  // --- Conversations handlers ---
  console.log('\n--- conversation handlers ---')

  await test('conversations:list returns paginated results', async () => {
    for (let i = 0; i < 3; i++) {
      upsertConversation({
        doubao_id: `list_${i}`,
        title: `Conv ${i}`,
        messages: [{ role: 'user', content: `msg ${i}` }]
      })
    }
    const result = await invokeHandler('conversations:list', {
      page: 1,
      pageSize: 10
    })
    assertEqual(result.success, true, 'success')
    assertEqual(result.data.total, 3, 'total')
    assertEqual(result.data.items.length, 3, 'items')
  })

  await test('conversations:get returns conversation detail', async () => {
    const conv = upsertConversation({
      doubao_id: 'get1',
      title: 'Detail Test',
      messages: [
        { role: 'user', content: 'question' },
        { role: 'assistant', content: 'answer' }
      ]
    })
    const result = await invokeHandler('conversations:get', conv.id)
    assertEqual(result.success, true, 'success')
    assertEqual(result.data.title, 'Detail Test', 'title')
    assertEqual(result.data.messages.length, 2, 'messages')
  })

  await test('conversations:batch-delete marks as deleted', async () => {
    const conv = upsertConversation({
      doubao_id: 'del1',
      title: 'To Delete',
      messages: [{ role: 'user', content: 'x' }]
    })
    const result = await invokeHandler('conversations:batch-delete', [conv.id])
    assertEqual(result.success, true, 'success')
    assertEqual(result.data.deletedCount, 1, 'deleted count')
  })

  // TODO-045 (red-first): a provisioned-but-unlicensed profile must leave a
  // structured gate-block trace and must not run the DB status update.
  await test('conversations:batch-delete traces a gate-blocked attempt and leaves rows untouched (TODO-045)', async () => {
    const gateDir = fs.mkdtempSync(path.join(osMod.tmpdir(), 'douxia-ipc-gate-'))
    const gateFixture = path.join(gateDir, 'provisioned.json')
    fs.writeFileSync(gateFixture, JSON.stringify({
      baseUrl: 'https://fake.example/api/v1',
      appId: 'app-gate-ipc-1',
      publicKeyHex: 'ab'.repeat(32),
      enabled: true,
      appSlug: 'douxia'
    }))
    const prevDefaults = process.env.LIANXIA_DEFAULTS_PATH
    const prevE2E = process.env.DOUXIA_E2E
    const warnings = []
    const logs = []
    const origWarn = console.warn
    const origLog = console.log
    console.warn = (line) => { warnings.push(String(line)) }
    console.log = (...args) => { logs.push(args.map(String).join(' ')) }
    try {
      delete process.env.DOUXIA_E2E
      process.env.LIANXIA_DEFAULTS_PATH = gateFixture

      const conv = upsertConversation({
        doubao_id: 'gate_del_1',
        title: 'Gate Blocked',
        messages: [{ role: 'user', content: 'x' }]
      })
      const result = await invokeHandler('conversations:batch-delete', [conv.id])
      assertEqual(result.success, false, 'gate blocks the delete')
      assertEqual(result.error.code, 'LICENSE_GATE', 'gate error code')
      assertEqual(result.error.message, '未获取到许可', 'gate reason surfaced')

      const after = await invokeHandler('conversations:get', conv.id)
      assertEqual(after.success, true, 'row still readable')
      assertEqual(after.data.status, 'active', 'row stays active on the blocked path')

      const warnLines = warnings
        .map((line) => { try { return JSON.parse(line) } catch { return null } })
        .filter(Boolean)
      const gateWarn = warnLines.find((rec) =>
        rec.level === 'WARN' && typeof rec.message === 'string' && rec.message.includes('batch-delete'))
      if (!gateWarn) throw new Error('no structured gate-block WARN for batch-delete')
      assertEqual(gateWarn.fields.operation, 'conversations:batch-delete', 'operation recorded')
      assertEqual(gateWarn.fields.count, 1, 'selected count recorded')
      assertEqual(gateWarn.fields.reason, '未获取到许可', 'gate reason recorded')

      if (logs.some((line) => line.includes('[delete] Deleting conversations') || line.includes('[delete] Deleted count'))) {
        throw new Error('delete DB trace emitted on the blocked path')
      }
    } finally {
      console.warn = origWarn
      console.log = origLog
      if (prevDefaults === undefined) delete process.env.LIANXIA_DEFAULTS_PATH
      else process.env.LIANXIA_DEFAULTS_PATH = prevDefaults
      if (prevE2E === undefined) delete process.env.DOUXIA_E2E
      else process.env.DOUXIA_E2E = prevE2E
      try { fs.rmSync(gateDir, { recursive: true, force: true }) } catch {}
    }
  })

  await test('conversations:batch-archive marks as archived', async () => {
    const conv = upsertConversation({
      doubao_id: 'arch1',
      title: 'To Archive',
      messages: [{ role: 'user', content: 'x' }]
    })
    const result = await invokeHandler('conversations:batch-archive', [conv.id])
    assertEqual(result.success, true, 'success')
    assertEqual(result.data.archivedCount, 1, 'archived count')
  })

  await test('conversations:groups lists platform groups and list filters by group', async () => {
    upsertConversation({
      vendor: 'yuanbao',
      vendor_id: 'grp_ipc_1',
      title: 'Grouped conv',
      group_name: 'Translator',
      messages: [{ role: 'user', content: 'x' }]
    })
    upsertConversation({
      vendor: 'doubao',
      vendor_id: 'grp_ipc_2',
      title: 'Ungrouped conv',
      messages: [{ role: 'user', content: 'x' }]
    })

    const groups = await invokeHandler('conversations:groups')
    assertEqual(groups.success, true, 'groups success')
    const translator = (groups.data || []).find((g) => g.group_name === 'Translator')
    if (!translator) throw new Error('Translator group missing from conversations:groups')
    if (translator.count < 1) throw new Error('Translator count should be >= 1')
    if ((groups.data || []).some((g) => !g.group_name)) throw new Error('null groups must not be listed')

    const filtered = await invokeHandler('conversations:list', { page: 1, pageSize: 50, group: 'Translator' })
    assertEqual(filtered.success, true, 'filtered list success')
    if (filtered.data.items.length !== 1) {
      throw new Error('group filter should return exactly 1, got ' + filtered.data.items.length)
    }
    if (filtered.data.items[0].group_name !== 'Translator') throw new Error('group filter leaked wrong row')
  })

  // --- Tags handlers ---
  console.log('\n--- tag handlers ---')

  await test('tags:list returns tags', async () => {
    createTag('Tag1')
    createTag('Tag2')
    const result = await invokeHandler('tags:list')
    assertEqual(result.success, true, 'success')
    if (result.data.length < 2) throw new Error('should have 2 tags')
  })

  await test('tags:create creates a new tag', async () => {
    const result = await invokeHandler('tags:create', 'NewTag', '#ff0000')
    assertEqual(result.success, true, 'success')
    assertEqual(result.data.name, 'NewTag', 'name')
  })

  await test('tags:update modifies tag', async () => {
    const tag = createTag('OldName')
    const result = await invokeHandler('tags:update', tag.id, { name: 'NewName', color: '#00ff00' })
    assertEqual(result.success, true, 'success')
    assertEqual(result.data.name, 'NewName', 'name')
  })

  await test('tags:delete removes tag', async () => {
    const tag = createTag('Temporary')
    const result = await invokeHandler('tags:delete', tag.id)
    assertEqual(result.success, true, 'success')
  })

  // --- Database handlers ---
  console.log('\n--- db handlers ---')

  await test('db:stats returns counts', async () => {
    upsertConversation({
      doubao_id: 'stats1',
      title: 'Stats Test',
      messages: [{ role: 'user', content: 'q' }]
    })
    const result = await invokeHandler('db:stats')
    assertEqual(result.success, true, 'success')
    // getDbStats returns conversationCount, but IPC may wrap differently
    if (typeof result.data !== 'object') throw new Error('data should be object')
  })

  await test('db:get-path returns path info', async () => {
    const result = await invokeHandler('db:get-path')
    assertEqual(result.success, true, 'success')
    if (!result.data.path) throw new Error('should have path')
  })

  // --- Share handlers ---
  console.log('\n--- share handlers ---')

  await test('share:status returns running state', async () => {
    const result = await invokeHandler('share:status')
    assertEqual(result.success, true, 'success')
    assertEqual(result.data.running, false, 'not running initially')
  })

  await test('share:start starts server', async () => {
    const startResult = await invokeHandler('share:start')
    assertEqual(startResult.success, true, 'start success')
    if (!startResult.data.url) throw new Error('should have url')
    if (!startResult.data.port) throw new Error('should have port')

    const statusResult = await invokeHandler('share:status')
    assertEqual(statusResult.data.running, true, 'running after start')

    // Stop it
    const stopResult = await invokeHandler('share:stop')
    assertEqual(stopResult.success, true, 'stop success')

    const afterStop = await invokeHandler('share:status')
    assertEqual(afterStop.data.running, false, 'not running after stop')
  })

  console.log('\n--- knowledge notes handlers ---')

  await test('notes:config-get returns defaults', async () => {
    const result = await invokeHandler('notes:config-get')
    assertEqual(result.success, true, 'success')
    assertEqual(result.data.note_local_folder, '', 'folder default')
    assertEqual(result.data.note_default_format, 'auto', 'format default')
    assertEqual(result.data.note_git_auto_push, false, 'auto-push default')
    assertEqual(result.data.note_subdir_by_topic, true, 'subdir default (plan §3)')
  })

  await test('notes:config-set/get roundtrip + rejects unknown keys/formats', async () => {
    const setResult = await invokeHandler('notes:config-set', {
      note_local_folder: '/tmp/douxia-notes-ipc-test',
      note_repo_url: 'https://gitee.com/x/y.git',
      note_default_format: 'single',
      note_git_auto_push: true,
      note_subdir_by_topic: 'true'
    })
    assertEqual(setResult.success, true, 'set success')

    const getResult = await invokeHandler('notes:config-get')
    assertEqual(getResult.data.note_local_folder, '/tmp/douxia-notes-ipc-test', 'folder saved')
    assertEqual(getResult.data.note_default_format, 'single', 'format saved')
    assertEqual(getResult.data.note_git_auto_push, true, 'auto-push bool')
    assertEqual(getResult.data.note_subdir_by_topic, true, 'subdir bool')

    const badKey = await invokeHandler('notes:config-set', { evil_key: 'x' })
    assertEqual(badKey.success, false, 'unknown key rejected')
    assertEqual(badKey.error.code, 'INVALID_KEY', 'INVALID_KEY code')

    const badFormat = await invokeHandler('notes:config-set', { note_default_format: 'nope' })
    assertEqual(badFormat.success, false, 'bad format rejected')
    assertEqual(badFormat.error.code, 'INVALID_FORMAT', 'INVALID_FORMAT code')
  })

  await test('notes:config-set is atomic: an invalid entry rejects the whole batch', async () => {
    const before = await invokeHandler('notes:config-get')
    assertEqual(before.success, true, 'config-get ok')

    const badBool = await invokeHandler('notes:config-set', { note_git_auto_push: 'banana' })
    assertEqual(badBool.success, false, 'non-boolean rejected')
    assertEqual(badBool.error.code, 'INVALID_VALUE', 'INVALID_VALUE code')

    const afterBool = await invokeHandler('notes:config-get')
    assertEqual(
      afterBool.data.note_git_auto_push,
      before.data.note_git_auto_push,
      'bad value not written'
    )

    // One valid + one invalid entry in the same batch → nothing is written.
    const batch = await invokeHandler('notes:config-set', {
      note_local_folder: '/tmp/douxia-atomic-should-not-stick',
      note_subdir_by_topic: 'nope'
    })
    assertEqual(batch.success, false, 'mixed batch rejected')
    assertEqual(batch.error.code, 'INVALID_VALUE', 'INVALID_VALUE for bad bool in batch')

    const afterBatch = await invokeHandler('notes:config-get')
    assertEqual(
      afterBatch.data.note_local_folder,
      before.data.note_local_folder,
      'valid key in rejected batch not written'
    )
    assertEqual(
      afterBatch.data.note_subdir_by_topic,
      before.data.note_subdir_by_topic,
      'invalid key unchanged'
    )
  })

  await test('notes:generate fails with NOTE_FOLDER_NOT_SET / FORMAT_UNSUPPORTED', async () => {
    setSetting('note_local_folder', '')
    const noFolder = await invokeHandler('notes:generate', { conversationIds: ['whatever'] })
    assertEqual(noFolder.success, false, 'fails without folder')
    assertEqual(noFolder.error.code, 'NOTE_FOLDER_NOT_SET', 'NOTE_FOLDER_NOT_SET code')

    setSetting('note_local_folder', require('os').tmpdir())
    const badFormat = await invokeHandler('notes:generate', {
      conversationIds: ['whatever'],
      format: 'markdown'
    })
    assertEqual(badFormat.success, false, 'fails on unknown format')
    assertEqual(badFormat.error.code, 'FORMAT_UNSUPPORTED', 'FORMAT_UNSUPPORTED code')
  })

  await test('notes:preview returns the manifest without writing to disk', async () => {
    const os = require('os')
    const previewDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-notes-preview-'))
    setSetting('note_local_folder', previewDir)
    setSetting('note_subdir_by_topic', 'false')
    setSetting('ai_provider', 'deepseek')
    setSetting('ai_credentials', JSON.stringify({ deepseek: { apiKey: 'sk-unit-test' } }))

    const conv = upsertConversation({
      vendor: 'doubao',
      vendor_id: `e2e-notes-preview-${Date.now()}`,
      title: 'IPC 预览测试对话',
      messages: [
        { role: 'user', content: '什么是 CSRF？' },
        { role: 'assistant', content: 'CSRF 是跨站请求伪造……' }
      ]
    })

    const manifest = JSON.stringify({
      format: 'folder',
      title: 'CSRF 合集',
      topic_slug: 'csrf',
      files: [
        { rel_path: 'README.md', content: '# CSRF 合集\n\n索引' },
        { rel_path: '01-overview.md', content: '# Overview\n\n总览' },
        { rel_path: '02-defenses.md', content: '# Defenses\n\n防御' }
      ]
    })
    const restoreAi = stubAiContent(manifest)
    try {
      const result = await invokeHandler('notes:preview', {
        conversationIds: [conv.id],
        format: 'folder'
      })
      assertEqual(result.success, true, 'preview success')
      assertEqual(result.data.format, 'folder', 'preview resolves the folder shape')
      assertEqual(result.data.json.files.length, 3, 'three files previewed')
      const readme = result.data.json.files.find((f) => f.rel_path === 'README.md')
      if (!readme) throw new Error('README missing from preview')
      const first = result.data.json.files.find((f) => f.rel_path === '01-overview.md')
      if (!first.content.includes('|:---|---:|')) {
        throw new Error('bottom navigation missing from the previewed folder doc')
      }
      if (readme.content.includes('|:---|---:|')) {
        throw new Error('README must never carry bottom navigation')
      }
      if (fs.readdirSync(previewDir).length !== 0) {
        throw new Error('preview must not write anything to disk')
      }
      const listRes = await invokeHandler('notes:list')
      assertEqual(listRes.success, true, 'list ok after preview')
      assertEqual(listRes.data.total, 0, 'preview writes no history record')
    } finally {
      fs.rmSync(previewDir, { recursive: true, force: true })
      restoreAi()
    }
  })

  await test('notes:generate reports AI_NOT_CONFIGURED without AI credentials', async () => {
    const os = require('os')
    const noteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-notes-ai-'))
    setSetting('note_local_folder', noteDir)
    try {
      const conv = upsertConversation({
        vendor: 'doubao',
        vendor_id: `e2e-notes-ai-${Date.now()}`,
        title: 'IPC 无 AI 凭证对话',
        messages: [
          { role: 'user', content: '你好' },
          { role: 'assistant', content: '你好，很高兴见到你。' }
        ]
      })
      const res = await invokeHandler('notes:generate', { conversationIds: [conv.id] })
      assertEqual(res.success, false, 'generate fails without AI credentials')
      assertEqual(res.error.code, 'AI_NOT_CONFIGURED', 'AI_NOT_CONFIGURED code')
      const list = await invokeHandler('notes:list')
      assertEqual(list.data.total, 0, 'no history record on AI failure')
    } finally {
      fs.rmSync(noteDir, { recursive: true, force: true })
    }
  })

  await test('notes:has-doc-map returns per-conversation note counts (badge map)', async () => {
    const { createGeneratedNote } = require('../src/main/database')
    createGeneratedNote({ title: 'badge-a', localFolder: '/tmp/n', relPaths: [], sourceConversationIds: ['conv-1', 'conv-2'] })
    createGeneratedNote({ title: 'badge-b', localFolder: '/tmp/n', relPaths: [], sourceConversationIds: ['conv-2'] })

    const result = await invokeHandler('notes:has-doc-map', ['conv-1', 'conv-2', 'conv-3'])
    assertEqual(result.success, true, 'success')
    assertEqual(result.data['conv-1'], 1, 'conv-1 counted once')
    assertEqual(result.data['conv-2'], 2, 'conv-2 counted twice')
    assertEqual('conv-3' in result.data, false, 'conv-3 absent when it has no notes')

    // Malformed input must not throw — the badge is best-effort UI.
    const bad = await invokeHandler('notes:has-doc-map', 'not-an-array')
    assertEqual(bad.success, true, 'non-array tolerated')
    assertEqual(Object.keys(bad.data).length, 0, 'empty map')
  })

  await test('notes:generate happy path writes a markdown file via stubbed AI', async () => {
    const os = require('os')
    const noteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-notes-ipc-'))
    setSetting('note_local_folder', noteDir)
    setSetting('note_subdir_by_topic', 'false')
    setSetting('ai_provider', 'deepseek')
    setSetting('ai_credentials', JSON.stringify({ deepseek: { apiKey: 'sk-unit-test' } }))

    const conv = upsertConversation({
      vendor: 'doubao',
      vendor_id: `e2e-notes-ipc-${Date.now()}`,
      title: 'IPC 笔记测试对话',
      messages: [
        { role: 'user', content: '什么是 XSS？' },
        { role: 'assistant', content: 'XSS 是跨站脚本攻击……' }
      ]
    })

    const manifest = JSON.stringify({
      title: 'XSS 笔记',
      topic_slug: 'xss',
      files: [{ rel_path: 'xss.md', content: '# XSS\n\n跨站脚本攻击。' }]
    })
    const restoreAi = stubAiContent(manifest)
    try {
      const result = await invokeHandler('notes:generate', { conversationIds: [conv.id] })
      assertEqual(result.success, true, 'generate success')
      assertEqual(result.data.written.length, 1, 'one file written')
      assertEqual(result.data.format, 'single', 'format single')
      const written = result.data.written[0]
      if (!fs.existsSync(written)) throw new Error('written file missing')
      const content = fs.readFileSync(written, 'utf-8')
      if (!content.includes('# XSS')) throw new Error('content mismatch')
    } finally {
      fs.rmSync(noteDir, { recursive: true, force: true })
      restoreAi()
    }
  })

  await test('notes:list / regenerate / delete-record round-trip (Phase 3)', async () => {
    const os = require('os')
    const noteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-notes-ipc-hist-'))
    setSetting('note_local_folder', noteDir)
    setSetting('note_subdir_by_topic', 'false')
    setSetting('note_git_auto_push', 'false')
    setSetting('ai_provider', 'deepseek')
    setSetting('ai_credentials', JSON.stringify({ deepseek: { apiKey: 'sk-unit-test' } }))

    const conv = upsertConversation({
      vendor: 'doubao',
      vendor_id: `e2e-notes-hist-${Date.now()}`,
      title: 'IPC 笔记历史对话',
      messages: [
        { role: 'user', content: '什么是 CSRF？' },
        { role: 'assistant', content: 'CSRF 是跨站请求伪造……' }
      ]
    })

    const manifest = JSON.stringify({
      title: 'CSRF 笔记',
      topic_slug: 'csrf',
      files: [{ rel_path: 'csrf.md', content: '# CSRF\n\n跨站请求伪造。' }]
    })
    const restoreAi = stubAiContent(manifest)
    try {
      const gen = await invokeHandler('notes:generate', { conversationIds: [conv.id] })
      assertEqual(gen.success, true, 'generate success')
      assertEqual(typeof gen.data.noteId, 'number', 'noteId returned')

      const list = await invokeHandler('notes:list')
      assertEqual(list.success, true, 'list success')
      assertEqual(list.data.total, 1, 'one history row')
      const row = list.data.items[0]
      assertEqual(row.title, 'CSRF 笔记', 'title stored')
      assertEqual(row.format, 'single', 'format stored')
      assertEqual(row.rel_paths.length, 1, 'rel paths parsed')
      assertEqual(row.rel_paths[0], 'csrf.md', 'rel path value')
      assertEqual(row.source_conversation_ids[0], conv.id, 'source conversation stored')
      assertEqual(row.local_folder, noteDir, 'folder stored')

      const regen = await invokeHandler('notes:regenerate', row.id)
      assertEqual(regen.success, true, 'regenerate success')
      assertEqual(regen.data.written.length, 1, 'regenerated one file')
      if (!fs.existsSync(regen.data.written[0])) throw new Error('regenerated file on disk')

      const listAfterRegen = await invokeHandler('notes:list')
      assertEqual(listAfterRegen.data.total, 1, 'regeneration updates the record in place')
      assertEqual(listAfterRegen.data.items[0].id, row.id, 'same record id kept after regenerate')
      assertEqual(listAfterRegen.data.items[0].title, 'CSRF 笔记', 'regenerated row keeps its title')

      const unknown = await invokeHandler('notes:open-folder', 999999)
      assertEqual(unknown.success, false, 'unknown id rejected')
      assertEqual(unknown.error.code, 'NOT_FOUND', 'NOT_FOUND code')

      const del = await invokeHandler('notes:delete-record', row.id)
      assertEqual(del.success, true, 'delete success')
      const listAfterDelete = await invokeHandler('notes:list')
      assertEqual(listAfterDelete.data.total, 0, 'record removed')
      if (!fs.existsSync(gen.data.written[0])) throw new Error('markdown file on disk is untouched')
    } finally {
      fs.rmSync(noteDir, { recursive: true, force: true })
      restoreAi()
    }
  })

  await test('notes:regenerate overwrites the original file when the model renames it (TODO-013)', async () => {
    const os = require('os')
    const noteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-notes-ipc-regen-'))
    setSetting('note_local_folder', noteDir)
    setSetting('note_subdir_by_topic', 'false')
    setSetting('note_git_auto_push', 'false')
    setSetting('ai_provider', 'deepseek')
    setSetting('ai_credentials', JSON.stringify({ deepseek: { apiKey: 'sk-unit-test' } }))

    const conv = upsertConversation({
      vendor: 'doubao',
      vendor_id: `e2e-notes-regen-${Date.now()}`,
      title: 'IPC 重生成对话',
      messages: [
        { role: 'user', content: '什么是 CSRF？' },
        { role: 'assistant', content: 'CSRF 是跨站请求伪造……' }
      ]
    })

    let restoreAi = null
    const stubManifest = (relPath, marker) => {
      const manifest = JSON.stringify({
        title: 'CSRF 笔记',
        topic_slug: 'csrf',
        files: [{ rel_path: relPath, content: `# CSRF\n\n${marker}` }]
      })
      if (restoreAi) restoreAi()
      restoreAi = stubAiContent(manifest)
    }
    try {
      stubManifest('csrf.md', '第一版')
      const gen = await invokeHandler('notes:generate', { conversationIds: [conv.id] })
      assertEqual(gen.success, true, 'generate success')

      // The AI now answers with a drifted file name — regenerate must overwrite
      // the recorded file in place, not save a second one next to it.
      stubManifest('csrf-v2.md', '第二版')
      const list = await invokeHandler('notes:list')
      const regen = await invokeHandler('notes:regenerate', list.data.items[0].id)
      assertEqual(regen.success, true, 'regenerate success')

      const files = fs
        .readdirSync(noteDir)
        .filter((f) => fs.statSync(path.join(noteDir, f)).isFile())
      assertEqual(files.length, 1, 'no second file appeared on disk')
      assertEqual(files[0], 'csrf.md', 'original file name kept')
      const content = fs.readFileSync(path.join(noteDir, 'csrf.md'), 'utf-8')
      if (!content.includes('第二版')) throw new Error('original file not overwritten in place')
      if (fs.existsSync(path.join(noteDir, 'csrf-v2.md'))) throw new Error('regenerate saved a new file')

      const listAfter = await invokeHandler('notes:list')
      assertEqual(listAfter.data.items[0].rel_paths[0], 'csrf.md', 'record still points at the original file')
    } finally {
      fs.rmSync(noteDir, { recursive: true, force: true })
      if (restoreAi) restoreAi()
    }
  })

  await test('notes:generate streams notes:on-progress phases to the main window (§12.4)', async () => {
    const os = require('os')
    const noteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-notes-prog-'))
    setSetting('note_local_folder', noteDir)
    setSetting('note_subdir_by_topic', 'false')
    setSetting('ai_provider', 'deepseek')
    setSetting('ai_credentials', JSON.stringify({ deepseek: { apiKey: 'sk-unit-test' } }))

    const conv = upsertConversation({
      vendor: 'doubao',
      vendor_id: `e2e-notes-prog-${Date.now()}`,
      title: 'IPC 进度事件对话',
      messages: [
        { role: 'user', content: '什么是 SSRF？' },
        { role: 'assistant', content: 'SSRF 是服务端请求伪造……' }
      ]
    })

    const manifest = JSON.stringify({
      title: 'SSRF 笔记',
      topic_slug: 'ssrf',
      files: [{ rel_path: 'ssrf.md', content: '# SSRF\n\n服务端请求伪造。' }]
    })
    const restoreAi = stubAiContent(manifest)

    const sent = []
    const prevWindow = global.__mainWindow
    global.__mainWindow = { webContents: { send: (channel, ev) => sent.push({ channel, ev }) } }
    try {
      const result = await invokeHandler('notes:generate', { conversationIds: [conv.id] })
      assertEqual(result.success, true, 'generate success')
      assertEqual(result.data.conversationIds.includes(conv.id), true, 'conversationIds in result')

      if (sent.length === 0) throw new Error('no notes:on-progress events sent')
      const channels = [...new Set(sent.map((s) => s.channel))]
      assertEqual(channels.length === 1 && channels[0] === 'notes:on-progress', true, 'only notes:on-progress emitted')

      const phases = sent.map((s) => s.ev.phase)
      for (const p of ['merge', 'ai', 'write', 'git']) {
        if (!phases.includes(p)) throw new Error(`missing phase ${p}: ${phases.join(',')}`)
      }
      const order = { merge: 0, ai: 1, write: 2, git: 3 }
      for (let i = 1; i < phases.length; i++) {
        if (order[phases[i]] < order[phases[i - 1]]) {
          throw new Error(`phases ran backwards: ${phases.join(',')}`)
        }
      }
      if (!sent.every((s) => Array.isArray(s.ev.ids) && s.ev.ids.includes(conv.id))) {
        throw new Error('event ids missing the requested conversation')
      }
      if (!sent.every((s) => typeof s.ev.label === 'string' && s.ev.label.length > 0)) {
        throw new Error('event label missing')
      }

      // Preview must NOT stream progress — nothing settles that state (§6/§12.4).
      sent.length = 0
      const prev = await invokeHandler('notes:preview', { conversationIds: [conv.id] })
      assertEqual(prev.success, true, 'preview success')
      assertEqual(sent.length, 0, 'preview emits no progress events')
    } finally {
      global.__mainWindow = prevWindow
      fs.rmSync(noteDir, { recursive: true, force: true })
      restoreAi()
    }
  })

  await test('notes:outdated-map / notes:list outdated / notes:list-by-conversation (§12.5)', async () => {
    const { createHash } = require('crypto')
    const { mergeConversationList, mergedPromptText } = require('../src/main/notes/merge')
    const { createGeneratedNote, getDb } = require('../src/main/database')

    const fresh = upsertConversation({
      vendor: 'doubao',
      vendor_id: `e2e-notes-fresh-${Date.now()}`,
      title: '未过期对话',
      messages: [
        { role: 'user', content: '问题' },
        { role: 'assistant', content: '回答' }
      ]
    })
    const stale = upsertConversation({
      vendor: 'doubao',
      vendor_id: `e2e-notes-stale-${Date.now()}`,
      title: '过期对话',
      messages: [
        { role: 'user', content: '问题' },
        { role: 'assistant', content: '回答' }
      ]
    })

    const freshHash = createHash('sha256')
      .update(mergedPromptText(mergeConversationList([getConversation(fresh.id)])))
      .digest('hex')
      .slice(0, 16)

    createGeneratedNote({
      title: '新鲜笔记',
      localFolder: '/tmp/n',
      relPaths: ['fresh.md'],
      sourceConversationIds: [fresh.id],
      contentHash: freshHash
    })
    createGeneratedNote({
      title: '过期笔记',
      localFolder: '/tmp/n',
      relPaths: ['stale.md'],
      sourceConversationIds: [stale.id],
      contentHash: 'deadbeefdeadbeef'
    })

    // Force the stale conversation's updated_at past its note's created_at so
    // the pre-filter passes deterministically (the hash then reports the drift).
    getDb()
      .prepare("UPDATE conversations SET updated_at = datetime('now','localtime','+1 second') WHERE id = ?")
      .run(stale.id)

    const mapRes = await invokeHandler('notes:outdated-map', [fresh.id, stale.id, 'no-such-conv'])
    assertEqual(mapRes.success, true, 'outdated-map success')
    assertEqual(mapRes.data[stale.id], true, 'stale conversation flagged')
    assertEqual(fresh.id in mapRes.data, false, 'fresh conversation not flagged')
    assertEqual('no-such-conv' in mapRes.data, false, 'conversation without notes absent')

    const emptyMap = await invokeHandler('notes:outdated-map', [])
    assertEqual(emptyMap.success, true, 'empty input tolerated')
    assertEqual(Object.keys(emptyMap.data).length, 0, 'empty map')

    const listRes = await invokeHandler('notes:list')
    assertEqual(listRes.success, true, 'list success')
    const freshRow = listRes.data.items.find((r) => r.title === '新鲜笔记')
    const staleRow = listRes.data.items.find((r) => r.title === '过期笔记')
    if (!freshRow || !staleRow) throw new Error('seeded rows missing from notes:list')
    assertEqual(freshRow.outdated, false, 'fresh row outdated=false')
    assertEqual(staleRow.outdated, true, 'stale row outdated=true')

    const byConv = await invokeHandler('notes:list-by-conversation', stale.id)
    assertEqual(byConv.success, true, 'list-by-conversation success')
    assertEqual(byConv.data.items.length, 1, 'one row for the stale conversation')
    assertEqual(byConv.data.items[0].outdated, true, 'row carries the outdated flag')

    const missingConv = await invokeHandler('notes:list-by-conversation', 'no-such-conv')
    assertEqual(missingConv.success, true, 'unknown conversation returns empty, not an error')
    assertEqual(missingConv.data.items.length, 0, 'no rows')

    const badArg = await invokeHandler('notes:list-by-conversation', 12345)
    assertEqual(badArg.success, false, 'non-string conversation id rejected')
    assertEqual(badArg.error.code, 'INVALID_INPUT', 'INVALID_INPUT code')
  })

  await test('notes:open-file validates relPath ownership before opening (§12.3 预览)', async () => {
    const os = require('os')
    const noteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-notes-openfile-'))
    const noteFile = path.join(noteDir, 'note.md')
    fs.writeFileSync(noteFile, '# 预览测试')
    const { createGeneratedNote } = require('../src/main/database')
    const note = createGeneratedNote({
      title: '预览笔记',
      localFolder: noteDir,
      relPaths: ['note.md'],
      sourceConversationIds: []
    })

    try {
      const unknown = await invokeHandler('notes:open-file', { id: 999999, relPath: 'note.md' })
      assertEqual(unknown.success, false, 'unknown id rejected')
      assertEqual(unknown.error.code, 'NOT_FOUND', 'NOT_FOUND code')

      const traversal = await invokeHandler('notes:open-file', { id: note.id, relPath: '../escape.md' })
      assertEqual(traversal.success, false, 'non-owned relPath rejected')
      assertEqual(traversal.error.code, 'INVALID_INPUT', 'INVALID_INPUT code')

      const missingField = await invokeHandler('notes:open-file', { id: note.id })
      assertEqual(missingField.success, false, 'missing relPath rejected')
      assertEqual(missingField.error.code, 'INVALID_INPUT', 'INVALID_INPUT code')

      // Valid ownership: shell.openPath resolves (empty string) or reports the
      // OS error (OPEN_FAILED in headless envs) — never INVALID_INPUT/NOT_FOUND.
      const opened = await invokeHandler('notes:open-file', { id: note.id, relPath: 'note.md' })
      if (!opened.success && opened.error.code !== 'OPEN_FAILED') {
        throw new Error(`unexpected error for a valid file: ${JSON.stringify(opened.error)}`)
      }
    } finally {
      // shell.openPath may hand the file to an OS viewer that keeps it open on
      // Windows (EPERM on delete). The temp dir is disposable, so a failed
      // cleanup must not fail assertions that already passed.
      try {
        fs.rmSync(noteDir, { recursive: true, force: true })
      } catch {
        // ignored: transient OS lock on a disposable temp dir
      }
    }
  })

  // TODO-009: the record is a DB row, the .md lives in the user's own folder —
  // after a hand deletion the open handlers must report the dedicated
  // FILE_MISSING / FOLDER_MISSING codes instead of shell.openPath's raw
  // "Failed to open path" (identical to "no app to open .md").
  await test('notes:open-file / notes:open-folder report FILE_MISSING / FOLDER_MISSING when the on-disk note is gone (TODO-009)', async () => {
    const os = require('os')
    const noteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-notes-missing-'))
    const noteFile = path.join(noteDir, 'note.md')
    fs.writeFileSync(noteFile, '# 将被手工删除')
    const { createGeneratedNote } = require('../src/main/database')
    const note = createGeneratedNote({
      title: '文件被删笔记',
      localFolder: noteDir,
      relPaths: ['note.md'],
      sourceConversationIds: []
    })

    try {
      // Hand-deleted file, DB record kept → preview must not surface OPEN_FAILED.
      fs.unlinkSync(noteFile)
      const fileMissing = await invokeHandler('notes:open-file', { id: note.id, relPath: 'note.md' })
      assertEqual(fileMissing.success, false, 'missing file rejected')
      assertEqual(fileMissing.error.code, 'FILE_MISSING', 'FILE_MISSING code for a deleted file')

      // Whole folder gone → open-folder must not surface OPEN_FAILED either.
      fs.rmSync(noteDir, { recursive: true, force: true })
      const folderMissing = await invokeHandler('notes:open-folder', note.id)
      assertEqual(folderMissing.success, false, 'missing folder rejected')
      assertEqual(folderMissing.error.code, 'FOLDER_MISSING', 'FOLDER_MISSING code for a deleted folder')

      // File gone together with its folder → preview still reports FILE_MISSING.
      const fileGoneWithFolder = await invokeHandler('notes:open-file', { id: note.id, relPath: 'note.md' })
      assertEqual(fileGoneWithFolder.success, false, 'missing file rejected after folder removal')
      assertEqual(fileGoneWithFolder.error.code, 'FILE_MISSING', 'FILE_MISSING code after folder removal')
    } finally {
      fs.rmSync(noteDir, { recursive: true, force: true })
    }
  })

  // --- In-app preview read-back (TODO-012) ---
  console.log('\n--- notes:get-content (TODO-012) ---')

  await test('notes:get-content reads a note file back (UTF-8, multi-file, binary)', async () => {
    const os = require('os')
    const noteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-notes-getcontent-'))
    const mainFile = path.join(noteDir, 'note.md')
    const secondFile = path.join(noteDir, '02-second.md')
    const binFile = path.join(noteDir, 'blob.md')
    fs.writeFileSync(mainFile, '# 预览内容\n\n中文 **加粗**。', 'utf-8')
    fs.writeFileSync(secondFile, '# 第二篇\n\nsecond body', 'utf-8')
    // A "markdown" file that is really binary — read must succeed (NUL survives
    // as a char), the RENDERER decides it is not text.
    fs.writeFileSync(binFile, Buffer.from([0x23, 0x00, 0xff, 0xfe]))
    const { createGeneratedNote } = require('../src/main/database')
    const note = createGeneratedNote({
      title: '读盘笔记',
      localFolder: noteDir,
      relPaths: ['note.md', '02-second.md', 'blob.md'],
      sourceConversationIds: []
    })

    try {
      const read = await invokeHandler('notes:get-content', { id: note.id, relPath: 'note.md' })
      assertEqual(read.success, true, 'read success')
      assertEqual(read.data.content, '# 预览内容\n\n中文 **加粗**。', 'content round-trips byte-for-byte')
      assertEqual(read.data.relPath, 'note.md', 'relPath echoed')

      const second = await invokeHandler('notes:get-content', { id: note.id, relPath: '02-second.md' })
      assertEqual(second.success, true, 'second file read success')
      assertEqual(second.data.content, '# 第二篇\n\nsecond body', 'second file content')

      const bin = await invokeHandler('notes:get-content', { id: note.id, relPath: 'blob.md' })
      assertEqual(bin.success, true, 'binary-ish file still reads (renderer sniffs)')
      assertEqual(bin.data.content.includes('\u0000'), true, 'NUL byte preserved for the renderer sniff')
    } finally {
      fs.rmSync(noteDir, { recursive: true, force: true })
    }
  })

  await test('notes:get-content rejects with NOT_FOUND / INVALID_INPUT / FILE_MISSING / TOO_LARGE (TODO-012)', async () => {
    const os = require('os')
    const noteDir = fs.mkdtempSync(path.join(os.tmpdir(), 'douxia-notes-getcontent-err-'))
    const noteFile = path.join(noteDir, 'note.md')
    fs.writeFileSync(noteFile, '# 将被校验', 'utf-8')
    const { createGeneratedNote } = require('../src/main/database')
    const note = createGeneratedNote({
      title: '校验笔记',
      localFolder: noteDir,
      relPaths: ['note.md'],
      sourceConversationIds: []
    })

    try {
      const unknown = await invokeHandler('notes:get-content', { id: 999999, relPath: 'note.md' })
      assertEqual(unknown.success, false, 'unknown id rejected')
      assertEqual(unknown.error.code, 'NOT_FOUND', 'NOT_FOUND code')

      const notOwned = await invokeHandler('notes:get-content', { id: note.id, relPath: 'other.md' })
      assertEqual(notOwned.success, false, 'relPath outside rel_paths rejected')
      assertEqual(notOwned.error.code, 'INVALID_INPUT', 'INVALID_INPUT code for non-owned relPath')

      const traversal = await invokeHandler('notes:get-content', { id: note.id, relPath: '../escape.md' })
      assertEqual(traversal.success, false, 'traversal relPath rejected')
      assertEqual(traversal.error.code, 'INVALID_INPUT', 'INVALID_INPUT code for traversal')

      const missingField = await invokeHandler('notes:get-content', { id: note.id })
      assertEqual(missingField.success, false, 'missing relPath rejected')
      assertEqual(missingField.error.code, 'INVALID_INPUT', 'INVALID_INPUT code for missing field')

      // Non-regular file (a directory wearing a note name).
      fs.mkdirSync(path.join(noteDir, 'dir.md'))
      const dirNote = createGeneratedNote({
        title: '目录伪装笔记',
        localFolder: noteDir,
        relPaths: ['dir.md'],
        sourceConversationIds: []
      })
      const notRegular = await invokeHandler('notes:get-content', { id: dirNote.id, relPath: 'dir.md' })
      assertEqual(notRegular.success, false, 'non-regular file rejected')
      assertEqual(notRegular.error.code, 'INVALID_INPUT', 'INVALID_INPUT code for a directory')

      // Over the 2 MB preview cap.
      fs.writeFileSync(path.join(noteDir, 'big.md'), Buffer.alloc(2 * 1024 * 1024 + 1, 0x61))
      const bigNote = createGeneratedNote({
        title: '超限笔记',
        localFolder: noteDir,
        relPaths: ['big.md'],
        sourceConversationIds: []
      })
      const tooLarge = await invokeHandler('notes:get-content', { id: bigNote.id, relPath: 'big.md' })
      assertEqual(tooLarge.success, false, 'oversized file rejected')
      assertEqual(tooLarge.error.code, 'TOO_LARGE', 'TOO_LARGE code')

      // Hand-deleted file — same TODO-009 mapping as notes:open-file.
      fs.unlinkSync(noteFile)
      const fileMissing = await invokeHandler('notes:get-content', { id: note.id, relPath: 'note.md' })
      assertEqual(fileMissing.success, false, 'missing file rejected')
      assertEqual(fileMissing.error.code, 'FILE_MISSING', 'FILE_MISSING code')
    } finally {
      fs.rmSync(noteDir, { recursive: true, force: true })
    }
  })

  // --- Skill sync (TODO-007) ---
  console.log('\n--- skill sync handlers (TODO-007) ---')

  // Upstream-shaped source folder: the whitelist plus the deliberately
  // non-embedded entries (README.md / references/add_bottom_nav.py / evals/).
  function makeSkillSource(root, skip) {
    const { SKILL_SYNC_WHITELIST, SKILL_SYNC_EXCLUDED } = require('../src/main/notes/sync')
    const src = path.join(root, 'src-skill')
    fs.mkdirSync(path.join(src, 'references'), { recursive: true })
    for (const rel of [...SKILL_SYNC_WHITELIST, ...SKILL_SYNC_EXCLUDED]) {
      if (skip.includes(rel)) continue
      const abs = path.join(src, rel)
      fs.mkdirSync(path.dirname(abs), { recursive: true })
      fs.writeFileSync(abs, `# synced ${rel}\n`)
    }
    return src
  }

  await test('notes:sync-skill rejects an empty source (INVALID_INPUT)', async () => {
    const res = await invokeHandler('notes:sync-skill', { sourceDir: '   ' })
    assertEqual(res.success, false, 'empty source rejected')
    assertEqual(res.error.code, 'INVALID_INPUT', 'INVALID_INPUT code')
  })

  await test('notes:sync-skill reports SKILL_SOURCE_INCOMPLETE and writes nothing', async () => {
    const root = fs.mkdtempSync(path.join(osMod.tmpdir(), 'douxia-skill-incomplete-'))
    try {
      const src = makeSkillSource(root, ['references/visual-assets.md'])
      const res = await invokeHandler('notes:sync-skill', { sourceDir: src })
      assertEqual(res.success, false, 'incomplete source rejected')
      assertEqual(res.error.code, 'SKILL_SOURCE_INCOMPLETE', 'SKILL_SOURCE_INCOMPLETE code')
      assertEqual(
        res.error.message.includes('references/visual-assets.md'),
        true,
        'missing file listed in the error'
      )

      const { getSkillWriteDir } = require('../src/main/notes/skill')
      assertEqual(fs.existsSync(getSkillWriteDir()), false, 'nothing written on an incomplete source')
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
    }
  })

  await test('notes:sync-skill copies the whitelist into userData and drops the prompt cache', async () => {
    const root = fs.mkdtempSync(path.join(osMod.tmpdir(), 'douxia-skill-sync-'))
    const { SKILL_SYNC_WHITELIST, SKILL_SYNC_EXCLUDED } = require('../src/main/notes/sync')
    const { buildSystemPrompt, getSkillWriteDir } = require('../src/main/notes/skill')
    try {
      const src = makeSkillSource(root, [])
      // Warm the in-memory prompt cache from the *shipped* snapshot first, so a
      // missing invalidation would be caught by the assertion below.
      assertEqual(
        buildSystemPrompt('brief').includes('synced SKILL.md'),
        false,
        'cache holds pre-sync bytes'
      )

      const res = await invokeHandler('notes:sync-skill', { sourceDir: src })
      assertEqual(res.success, true, 'sync success')
      assertEqual(res.data.copied.length, SKILL_SYNC_WHITELIST.length, 'every whitelist file copied')
      assertEqual(res.data.missing.length, 0, 'no missing files on success')
      assertEqual(res.data.skipped.length, SKILL_SYNC_EXCLUDED.length, 'excluded entries reported as skipped')

      const dest = getSkillWriteDir()
      for (const rel of SKILL_SYNC_WHITELIST) {
        assertEqual(fs.readFileSync(path.join(dest, rel), 'utf-8'), `# synced ${rel}\n`, `copied ${rel}`)
      }
      for (const rel of SKILL_SYNC_EXCLUDED) {
        assertEqual(fs.existsSync(path.join(dest, rel)), false, `not copied: ${rel}`)
      }

      // skill.ts must serve the freshly synced bytes, not the stale cache.
      assertEqual(
        buildSystemPrompt('brief').includes('synced SKILL.md'),
        true,
        'prompt rebuilt from the synced copy'
      )
    } finally {
      fs.rmSync(root, { recursive: true, force: true })
      try { fs.rmSync(getSkillWriteDir(), { recursive: true, force: true }) } catch {}
    }
  })

  console.log(`\n=== Results: ${passed} passed, ${failed} failed ===`)
  if (failures.length > 0) {
    console.log('Failures:')
    failures.forEach(f => console.log(`  - ${f}`))
  }

  // TODO-007: this run's scratch userData dir must not outlive the run.
  try { fsMod.rmSync(TEST_USER_DATA, { recursive: true, force: true }) } catch {}

  app.exit(failed > 0 ? 1 : 0)
})
