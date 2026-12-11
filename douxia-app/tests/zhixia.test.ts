import { describe, it, expect, vi, beforeEach, afterAll } from 'vitest'
import { chmodSync, mkdtempSync, rmSync, writeFileSync, readFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

// Keep the structured logger quiet and hermetic in unit tests.
vi.mock('../src/shared/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  detail: vi.fn(),
  trace: vi.fn(),
  log: vi.fn()
}))

import {
  assertPromptSize,
  zhixiaChildEnv,
  resolveZhixiaBinary,
  listZhixiaAgents,
  listZhixiaModels,
  stageZhixiaSecret,
  parseStreamEvents,
  probeConnection,
  runAgentTurn,
  scrubUserinfo,
  ZhixiaError,
  MAX_PROMPT_BYTES,
  DOUXIA_ZHIXIA_PROFILE
} from '../src/main/zhixia'

// ─── Stand-in zhixia binary ──────────────────────────────────────────────────
// A real binary is never invoked in tests (guide rule: inject stand-ins, never
// call real models/CLIs). The stand-in is a Node script created at runtime in
// the system temp folder; it records argv/stdin/relevant env to a JSON file the
// tests assert against, and its behavior is steered by FAKE_* env knobs.
const ZHIXIA_STANDIN_SKIP = process.platform === 'win32' // POSIX stand-in script
const describeStandIn = ZHIXIA_STANDIN_SKIP ? describe.skip : describe
const fakeDir = mkdtempSync(join(tmpdir(), 'douxia-zhixia-test-'))
const fakeBin = join(fakeDir, 'zhixia-standin.mjs')
const recordFile = join(fakeDir, 'record.json')

writeFileSync(
  fakeBin,
  `#!/usr/bin/env node
import { readFileSync, appendFileSync } from 'fs'
const args = process.argv.slice(2)
let input = ''
try { input = readFileSync(0, 'utf8') } catch { input = '' }
const record = {
  argv: args,
  stdin: input,
  zhixiaEnvKeys: Object.keys(process.env).filter((k) => /^zhixia_/i.test(k)),
  hasApiKeyEnv: Object.prototype.hasOwnProperty.call(process.env, 'ZHIXIA_API_KEY'),
  electronRunAsNode: Object.prototype.hasOwnProperty.call(process.env, 'ELECTRON_RUN_AS_NODE')
}
const rf = process.env.FAKE_RECORD_FILE
if (rf) appendFileSync(rf, JSON.stringify(record) + '\\n')
const mode = process.env.FAKE_MODE || 'ok'
if (args.includes('--list-tools')) {
  if (mode === 'garbage') { console.log('this is not json at all'); process.exit(0) }
  if (mode === 'lognoise') {
    console.log('{"event":"app_start","level":"INFO"}')
    console.log(JSON.stringify([
      { tool: 'zhixia', available: true, compatible: true, version: '9.9', reason: '' },
      { tool: 'claude', available: false, compatible: true, version: '', reason: 'binary missing' }
    ]))
    process.exit(0)
  }
  if (mode === 'fail') { process.exit(1) }
  console.log(JSON.stringify([
    { tool: 'zhixia', available: true, compatible: true, version: '9.9', reason: '' },
    { tool: 'claude', available: true, compatible: true, version: '2.0', reason: '' }
  ]))
  process.exit(0)
}
if (args.includes('--list-models')) {
  if (mode === 'modelserror') { console.log(JSON.stringify({ tool: 'zhixia', available: true, error: 'model enumeration timed out' })); process.exit(0) }
  if (mode === 'modelsnote') { console.log(JSON.stringify({ tool: 'claude', available: true, note: 'native model enumeration not available; provide the model id explicitly' })); process.exit(0) }
  console.log(JSON.stringify({ tool: 'zhixia', models: ['model-a', 'model-b'] }))
  process.exit(0)
}
if (args.includes('--secret-set')) {
  if (mode === 'secretfail') { console.error('keystore backend unavailable'); process.exit(1) }
  process.exit(0)
}
// Agent run / connection probe: emit a stream-json event stream.
if (args.includes('--prompt-stdin')) {
  if (mode === 'timeout') { process.exit(124) }
  if (mode === 'fatal') { process.exit(1) }
  if (mode === 'newschema') {
    console.log(JSON.stringify({ schema_version: 2, type: 'run_start', run_id: 'r' }))
    process.exit(0)
  }
  if (mode === 'terminalerror') {
    console.log(JSON.stringify({ schema_version: 1, type: 'run_start', run_id: 'r' }))
    console.log(JSON.stringify({ schema_version: 1, type: 'result', status: 'error', turns: 1 }))
    console.log(JSON.stringify({ schema_version: 1, type: 'error', error_code: 'PROVIDER_AUTH', summary: 'bad key' }))
    process.exit(1)
  }
  if (mode === 'completed') {
    console.log(JSON.stringify({ schema_version: 1, type: 'run_start', run_id: 'r' }))
    console.log(JSON.stringify({ schema_version: 1, type: 'assistant_delta', text: '你好' }))
    console.log(JSON.stringify({ schema_version: 1, type: 'result', status: 'COMPLETED', turns: 1, tool_calls: [] }))
    process.exit(0)
  }
  console.log(JSON.stringify({ schema_version: 1, type: 'run_start', run_id: 'r' }))
  console.log(JSON.stringify({ schema_version: 1, type: 'assistant_delta', text: '你好' }))
  console.log('chatter line that is not json')
  console.log(JSON.stringify({ schema_version: 1, type: 'result', status: 'ok', turns: 1, tool_calls: [] }))
  process.exit(0)
}
process.exit(0)
`,
  'utf8'
)
try {
  chmodSync(fakeBin, 0o755)
} catch {
  /* best-effort; override resolution requires X_OK */
}

function readRecords(): Array<{ argv: string[]; stdin: string; zhixiaEnvKeys: string[]; hasApiKeyEnv: boolean; electronRunAsNode: boolean }> {
  const raw = readFileSync(recordFile, 'utf8').trim()
  if (!raw) return []
  return raw.split('\n').map((l) => JSON.parse(l))
}

afterAll(() => {
  try {
    rmSync(fakeDir, { recursive: true, force: true })
  } catch {
    /* best-effort */
  }
})

// ─── Pure-logic tests (platform-independent) ────────────────────────────────

describe('assertPromptSize (10 MiB guard, before any spawn)', () => {
  it('accepts a normal prompt', () => {
    expect(() => assertPromptSize('你好')).not.toThrow()
  })

  it('fails closed on an over-limit prompt with an actionable message', () => {
    const big = 'x'.repeat(MAX_PROMPT_BYTES + 1)
    expect(() => assertPromptSize(big)).toThrowError(ZhixiaError)
    try {
      assertPromptSize(big)
    } catch (e: any) {
      expect(e.kind).toBe('prompt_too_large')
      expect(e.retryable).toBe(false)
      expect(e.message).toContain('MiB')
    }
  })
})

describe('zhixiaChildEnv (ambient ZHIXIA_* filtered, draft key isolated)', () => {
  it('strips every ambient ZHIXIA_* variable case-insensitively', () => {
    const prev = { ...process.env }
    process.env.ZHIXIA_BASE_URL = 'https://stale.example.com'
    process.env.zhixia_api_key = 'stale'
    process.env.ZHIXIA_LOG_LEVEL = 'trace'
    try {
      const env = zhixiaChildEnv()
      expect(env.ZHIXIA_BASE_URL).toBeUndefined()
      expect(env.zhixia_api_key).toBeUndefined()
      expect(env.ZHIXIA_LOG_LEVEL).toBeUndefined()
    } finally {
      process.env = prev
    }
  })

  it('injects a draft key only as the child ZHIXIA_API_KEY and drops ELECTRON_RUN_AS_NODE', () => {
    const prev = { ...process.env }
    process.env.ELECTRON_RUN_AS_NODE = '1'
    process.env.KYLINKEYSTORE_DIR = '/kept'
    try {
      const env = zhixiaChildEnv('sk-draft-1')
      expect(env.ZHIXIA_API_KEY).toBe('sk-draft-1')
      expect(env.ELECTRON_RUN_AS_NODE).toBeUndefined()
      expect(env.KYLINKEYSTORE_DIR).toBe('/kept') // documented resolution entry, not a secret
      const noDraft = zhixiaChildEnv()
      expect(noDraft.ZHIXIA_API_KEY).toBeUndefined()
    } finally {
      process.env = prev
    }
  })
})

describe('resolveZhixiaBinary (strict override, name-on-PATH)', () => {
  it('treats an invalid DOUXIA_ZHIXIA_CLI override as not found — never a PATH fallback', () => {
    const prev = process.env.DOUXIA_ZHIXIA_CLI
    process.env.DOUXIA_ZHIXIA_CLI = join(fakeDir, 'does-not-exist')
    try {
      expect(() => resolveZhixiaBinary()).toThrowError(ZhixiaError)
      try {
        resolveZhixiaBinary()
      } catch (e: any) {
        expect(e.kind).toBe('missing_binary')
        expect(e.message).toContain('zhixia')
      }
    } finally {
      if (prev === undefined) delete process.env.DOUXIA_ZHIXIA_CLI
      else process.env.DOUXIA_ZHIXIA_CLI = prev
    }
  })

  it('accepts a valid override path', () => {
    if (ZHIXIA_STANDIN_SKIP) return
    const prev = process.env.DOUXIA_ZHIXIA_CLI
    process.env.DOUXIA_ZHIXIA_CLI = fakeBin
    try {
      expect(resolveZhixiaBinary()).toBe(fakeBin)
    } finally {
      if (prev === undefined) delete process.env.DOUXIA_ZHIXIA_CLI
      else process.env.DOUXIA_ZHIXIA_CLI = prev
    }
  })
})

describe('scrubUserinfo', () => {
  it('strips user:pass@ from a URL before it enters argv', () => {
    expect(scrubUserinfo('https://user:secret@api.example.com/v1')).toBe('https://api.example.com/v1')
    expect(scrubUserinfo('https://api.example.com/v1')).toBe('https://api.example.com/v1')
  })
})

describe('parseStreamEvents (NDJSON event contract)', () => {
  it('concatenates assistant_delta text and skips non-JSON chatter', () => {
    const stdout = [
      '{"schema_version":1,"type":"run_start","run_id":"r"}',
      'chatter — not json',
      '{"schema_version":1,"type":"assistant_delta","text":"你"}',
      '{"schema_version":1,"type":"assistant_delta","text":"好"}',
      '{"schema_version":1,"type":"result","status":"ok","turns":1}',
      ''
    ].join('\n')
    const ev = parseStreamEvents(stdout)
    expect(ev.assistantText).toBe('你好')
    expect(ev.resultStatus).toBe('ok')
    expect(ev.terminalError).toBe(false)
  })

  it('never assumes the last event is result — a terminal error after result marks failure', () => {
    const stdout = [
      '{"schema_version":1,"type":"result","status":"error"}',
      '{"schema_version":1,"type":"error","error_code":"PROVIDER_AUTH","summary":"bad key"}'
    ].join('\n')
    const ev = parseStreamEvents(stdout)
    expect(ev.terminalError).toBe(true)
    expect(ev.errorCode).toBe('PROVIDER_AUTH')
  })

  it('fails closed on a newer schema_version', () => {
    expect(() => parseStreamEvents('{"schema_version":2,"type":"run_start"}')).toThrowError(ZhixiaError)
  })

  it('treats tool_call as progress only (host never executes agent tools)', () => {
    const ev = parseStreamEvents('{"schema_version":1,"type":"tool_call","tool":"read_file"}')
    expect(ev.assistantText).toBe('')
    expect(ev.terminalError).toBe(false)
  })
})

// ─── Stand-in binary tests (POSIX) ───────────────────────────────────────────

describeStandIn('ZhiXia subprocess contracts (stand-in binary)', () => {
  const setEnv = (kv: Record<string, string | undefined>) => {
    for (const [k, v] of Object.entries(kv)) {
      if (v === undefined) delete process.env[k]
      else process.env[k] = v
    }
  }
  const savedEnv: Record<string, string | undefined> = {}
  const track = (k: string) => (savedEnv[k] = process.env[k])

  beforeEach(() => {
    if (ZHIXIA_STANDIN_SKIP) return
    track('DOUXIA_ZHIXIA_CLI')
    track('FAKE_MODE')
    track('FAKE_RECORD_FILE')
    track('ZHIXIA_BASE_URL')
    setEnv({ DOUXIA_ZHIXIA_CLI: fakeBin, FAKE_MODE: undefined, FAKE_RECORD_FILE: recordFile, ZHIXIA_BASE_URL: 'https://stale.example.com' })
    try {
      rmSync(recordFile, { force: true })
    } catch {
      /* first run */
    }
  })

  afterAll(() => {
    if (ZHIXIA_STANDIN_SKIP) return
    for (const [k, v] of Object.entries(savedEnv)) setEnv({ [k]: v })
  })

  it('listZhixiaAgents parses the tool list and tolerates leading log lines', async () => {
    setEnv({ FAKE_MODE: 'lognoise' })
    const res = await listZhixiaAgents()
    expect(res.ok).toBe(true)
    if (res.ok) {
      expect(res.agents.map((a) => a.tool)).toEqual(['zhixia', 'claude'])
      // Availability and reason pass through verbatim — failures are never
      // masked as available, and unavailable entries are never dropped.
      expect(res.agents[0].available).toBe(true)
      expect(res.agents[1].available).toBe(false)
      expect(res.agents[1].reason).toBe('binary missing')
    }
  })

  it('listZhixiaAgents returns an explicit failure on unparseable output — never a fake empty list', async () => {
    setEnv({ FAKE_MODE: 'garbage' })
    const res = await listZhixiaAgents()
    expect(res.ok).toBe(false)
    if (!res.ok) expect(res.reason).toContain('--list-tools')
  })

  it('listZhixiaModels distinguishes unknown (note/error) from a real model list', async () => {
    setEnv({ FAKE_MODE: 'modelserror' })
    const errRes = await listZhixiaModels('zhixia')
    expect(errRes.ok).toBe(false)
    if (!errRes.ok) expect(errRes.reason).toContain('timed out')

    setEnv({ FAKE_MODE: 'modelsnote' })
    const noteRes = await listZhixiaModels('claude')
    expect(noteRes.ok).toBe(false)

    setEnv({ FAKE_MODE: undefined })
    const okRes = await listZhixiaModels('zhixia')
    expect(okRes.ok).toBe(true)
    if (okRes.ok) expect(okRes.models).toEqual(['model-a', 'model-b'])
  })

  it('stageZhixiaSecret passes the key via stdin only — never in argv or logs', async () => {
    setEnv({ FAKE_MODE: undefined })
    await stageZhixiaSecret('zhixia', 'sk-very-secret-value')
    const recs = readRecords()
    const rec = recs.find((r) => r.argv.includes('--secret-set'))!
    expect(rec.argv).toEqual(['--secret-set', 'zhixia', '--profile', DOUXIA_ZHIXIA_PROFILE])
    expect(rec.argv.join(' ')).not.toContain('sk-very-secret-value')
    expect(rec.stdin).toBe('sk-very-secret-value')
    expect(rec.hasApiKeyEnv).toBe(false) // secret-set does not need the draft-key env
  })

  it('built-in store/probe/run share one DouXia profile and never touch the CLI default', async () => {
    setEnv({ FAKE_MODE: undefined })
    await stageZhixiaSecret('zhixia', 'sk-profile-key')
    await probeConnection({ agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://api.example.com/v1', model: 'm1' })
    await runAgentTurn({ agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://api.example.com/v1', model: 'm1' }, 'run-probe-key')

    const recs = readRecords()
    const profileAdds = recs.filter((r) => r.argv[0] === 'profile' && r.argv[1] === 'add')
    expect(profileAdds.length).toBeGreaterThan(0)
    for (const add of profileAdds) {
      expect(add.argv).toContain('--name')
      expect(add.argv[add.argv.indexOf('--name') + 1]).toBe(DOUXIA_ZHIXIA_PROFILE)
      expect(add.argv).toContain('--provider')
      expect(add.argv[add.argv.indexOf('--provider') + 1]).toBe('openai-compatible')
    }

    for (const marker of ['--secret-set', '--prompt-stdin']) {
      const calls = recs.filter((r) => r.argv.includes(marker))
      expect(calls.length).toBeGreaterThan(0)
      for (const call of calls) {
        expect(call.argv).toContain('--profile')
        expect(call.argv[call.argv.indexOf('--profile') + 1]).toBe(DOUXIA_ZHIXIA_PROFILE)
      }
    }

    const allArgv = recs.map((r) => r.argv.join(' ')).join('\n')
    expect(allArgv).not.toContain('nvidia')
    expect(allArgv).not.toContain('zhixia.zhixia.')
    expect(allArgv).not.toContain('set-default')
    expect(allArgv).not.toContain(' profile remove')
  })

  it('does not apply the DouXia CLI profile to external agents', async () => {
    setEnv({ FAKE_MODE: undefined })
    await stageZhixiaSecret('claude', 'sk-external')
    await probeConnection({ agent: 'claude', useByok: false })
    await runAgentTurn({ agent: 'claude', useByok: false }, 'external-run')

    const recs = readRecords()
    expect(recs.length).toBeGreaterThan(0)
    expect(recs.some((r) => r.argv.includes('--profile'))).toBe(false)
    expect(recs.some((r) => r.argv[0] === 'profile')).toBe(false)
  })

  it('stageZhixiaSecret fails closed with a bounded, key-free error message', async () => {
    setEnv({ FAKE_MODE: 'secretfail' })
    await expect(stageZhixiaSecret('zhixia', 'sk-abc')).rejects.toThrowError(ZhixiaError)
    try {
      await stageZhixiaSecret('zhixia', 'sk-abc')
    } catch (e: any) {
      expect(e.kind).toBe('config')
      expect(e.retryable).toBe(false)
      expect(e.message).not.toContain('sk-abc')
    }
  })

  it('probeConnection: real one-turn probe succeeds and never puts the prompt in argv', async () => {
    setEnv({ FAKE_MODE: undefined })
    const res = await probeConnection({ agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://api.example.com/v1', model: 'm1' })
    expect(res.success).toBe(true)
    const rec = readRecords().find((r) => r.argv.includes('--prompt-stdin'))!
    expect(rec.argv.join(' ')).not.toContain('Hi') // prompt travels via stdin, never argv
    expect(rec.stdin).toBe('Hi')
    expect(rec.argv).toContain('--model-source')
    expect(rec.argv).toContain('external')
    expect(rec.argv).toContain('--output-format')
    expect(rec.argv).toContain('stream-json')
    expect(rec.zhixiaEnvKeys).toEqual([]) // ambient ZHIXIA_BASE_URL filtered out
  })

  it('probeConnection accepts the real ZhiXia COMPLETED result status', async () => {
    setEnv({ FAKE_MODE: 'completed' })
    const res = await probeConnection({ agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: 'https://api.example.com/v1', model: 'm1' })
    expect(res).toEqual({ success: true, message: '连接成功' })
  })

  it('probeConnection fails closed without spawning when a built-in Base URL is missing', async () => {
    setEnv({ FAKE_MODE: undefined })
    const res = await probeConnection({ agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: '', model: 'm1' })
    expect(res.success).toBe(false)
    expect(res.message).toContain('Base URL')
    expect(existsSync(recordFile)).toBe(false)
  })

  it('probeConnection maps timeout (124) to a retryable-class failure message', async () => {
    setEnv({ FAKE_MODE: 'timeout' })
    const res = await probeConnection({ agent: 'claude', useByok: false })
    expect(res.success).toBe(false)
    expect(res.message).toContain('超时')
  })

  it('probeConnection treats a terminal error event as failure even with a result present', async () => {
    setEnv({ FAKE_MODE: 'terminalerror' })
    const res = await probeConnection({ agent: 'zhixia', useByok: true, baseUrl: 'https://api.example.com/v1', provider: 'openai-compatible' })
    expect(res.success).toBe(false)
    expect(res.message).not.toContain('PROVIDER_AUTH') // diagnostics never reach the user copy
  })

  it('probeConnection fails closed on a newer event schema_version', async () => {
    setEnv({ FAKE_MODE: 'newschema' })
    await expect(
      probeConnection({ agent: 'zhixia', useByok: true, baseUrl: 'https://api.example.com/v1', provider: 'openai-compatible' })
    ).rejects.toThrowError(ZhixiaError)
  })

  it('probeConnection omits model-source/base-url flags for a model-only external agent', async () => {
    setEnv({ FAKE_MODE: undefined })
    await probeConnection({ agent: 'claude', useByok: false, model: '' })
    const rec = readRecords().filter((r) => r.argv.includes('--prompt-stdin')).pop()!
    expect(rec.argv).not.toContain('--model-source')
    expect(rec.argv).not.toContain('--base-url')
  })

  it('runAgentTurn returns the final assistant text and maps exit codes to error classes', async () => {
    setEnv({ FAKE_MODE: undefined })
    const ok = await runAgentTurn({ agent: 'zhixia', useByok: true, baseUrl: 'https://api.example.com/v1', provider: 'openai-compatible' }, '写一段摘要')
    expect(ok.text).toBe('你好')
    expect(ok.exitCode).toBe(0)

    setEnv({ FAKE_MODE: 'fatal' })
    await expect(runAgentTurn({ agent: 'zhixia', useByok: true, baseUrl: 'https://x', provider: 'openai-compatible' }, 'p')).rejects.toThrowError(ZhixiaError)

    setEnv({ FAKE_MODE: 'timeout' })
    try {
      await runAgentTurn({ agent: 'claude', useByok: false }, 'p')
    } catch (e: any) {
      expect(e.kind).toBe('timeout')
      expect(e.retryable).toBe(true) // timeout is the only auto-retryable class
    }
  })

  it('runAgentTurn fails closed without spawning when a built-in Base URL is missing', async () => {
    setEnv({ FAKE_MODE: undefined })
    await expect(runAgentTurn({ agent: 'zhixia', useByok: true, provider: 'openai-compatible', baseUrl: '' }, 'p')).rejects.toThrowError(ZhixiaError)
    expect(existsSync(recordFile)).toBe(false)
  })

  it('runAgentTurn enforces the prompt-size guard before spawning', async () => {
    setEnv({ FAKE_MODE: undefined })
    try {
      rmSync(recordFile, { force: true })
    } catch {
      /* ok */
    }
    await expect(runAgentTurn({ agent: 'claude', useByok: false }, 'x'.repeat(MAX_PROMPT_BYTES + 1))).rejects.toThrowError(ZhixiaError)
    expect(existsSync(recordFile)).toBe(false) // no child was ever spawned
  })
})
