/**
 * CLI unit tests (pure paths only — argv parsing, envelopes, vendor
 * resolution, sidebar normalization, render helpers). DB-backed and
 * Playwright flows run under Electron in tests/cli-test-runner.cjs,
 * because better-sqlite3 is compiled for the Electron ABI.
 */
import { describe, expect, it } from 'vitest'
import { flagBool, flagInt, flagString, parseArgs } from '../src/cli/args'
import { CliError, emitError, emitResult, type CliIo, type JsonEnvelope } from '../src/cli/output'
import { resolveVendorNames, KNOWN_VENDORS } from '../src/cli/vendors'
import { resolveDbPath } from '../src/cli/db'
import { normalizeSidebar, captureExpr } from '../src/cli/headless'
import { runCli } from '../src/cli/index'
import { computeImportFailure } from '../src/cli/commands/import'
import { conversationToMarkdown, sanitizeFilename } from '../src/shared/conversation-export'

function memoryIo(): CliIo & { outText: string; errText: string } {
  const io = {
    outText: '',
    errText: '',
    out(t: string) {
      this.outText += t + '\n'
    },
    err(t: string) {
      this.errText += t + '\n'
    }
  }
  return io
}

describe('parseArgs', () => {
  it('splits command, sub-action and positionals', () => {
    const a = parseArgs(['tags', 'export', '--format', 'csv'])
    expect(a.command).toBe('tags')
    expect(a.action).toBe('export')
    expect(a.flags.format).toBe('csv')
  })

  it('supports --flag=value and bare boolean flags', () => {
    const a = parseArgs(['list', '--page=2', '--json'])
    expect(a.flags.page).toBe('2')
    expect(a.flags.json).toBe(true)
  })

  it('treats -30 style tokens as values, not flags', () => {
    const a = parseArgs(['cleanup', '--expire', '-30'])
    expect(a.flags.expire).toBe('-30')
  })

  it('maps -h to --help', () => {
    expect(parseArgs(['-h']).flags.help).toBe(true)
  })

  it('boolean flags never consume the next token', () => {
    const a = parseArgs(['--help', 'list'])
    expect(a.flags.help).toBe(true)
    expect(a.command).toBe('list')

    const b = parseArgs(['import', '--no-groups', '--json'])
    expect(b.flags['no-groups']).toBe(true)
    expect(b.flags.json).toBe(true)
    expect(b.command).toBe('import')
  })

  it('value flags still consume the next token', () => {
    const a = parseArgs(['list', '--tag', '5', '--json'])
    expect(a.flags.tag).toBe('5')
    expect(a.flags.json).toBe(true)
  })

  it('explicit --json=false keeps the string value', () => {
    expect(parseArgs(['list', '--json=false']).flags.json).toBe('false')
  })

  it('collects positionals after --', () => {
    const a = parseArgs(['tags', 'export', '--', '--raw'])
    expect(a.command).toBe('tags')
    expect(a.action).toBe('export')
    expect(a.positionals).toEqual(['--raw'])
    expect(a.flags.raw).toBeUndefined()
  })
})

describe('flag helpers', () => {
  it('flagInt parses and rejects garbage', () => {
    expect(flagInt(parseArgs(['x', '--page', '5']), 'page')).toBe(5)
    expect(flagInt(parseArgs(['x']), 'page', 7)).toBe(7)
    expect(() => flagInt(parseArgs(['x', '--page', 'abc']), 'page')).toThrow(CliError)
  })

  it('flagBool parses booleans and rejects garbage', () => {
    expect(flagBool(parseArgs(['x', '--headed']), 'headed')).toBe(true)
    expect(flagBool(parseArgs(['x', '--headed=false']), 'headed')).toBe(false)
    expect(() => flagBool(parseArgs(['x', '--headed=maybe']), 'headed')).toThrow(CliError)
  })

  it('flagString returns undefined for bare flags', () => {
    expect(flagString(parseArgs(['x', '--json']), 'json')).toBeUndefined()
    expect(flagString(parseArgs(['x', '--out', 'dir']), 'out')).toBe('dir')
  })
})

describe('resolveVendorNames', () => {
  it('expands all to the full list', () => {
    expect(resolveVendorNames(undefined, KNOWN_VENDORS)).toEqual([...KNOWN_VENDORS])
    expect(resolveVendorNames('all', KNOWN_VENDORS)).toEqual([...KNOWN_VENDORS])
  })

  it('accepts a comma list and deduplicates', () => {
    expect(resolveVendorNames('doubao,gpt,doubao', KNOWN_VENDORS)).toEqual(['doubao', 'gpt'])
  })

  it('rejects unknown vendors with a usage error', () => {
    try {
      resolveVendorNames('doubao,nope', KNOWN_VENDORS)
      expect.unreachable()
    } catch (e) {
      expect(e).toBeInstanceOf(CliError)
      expect((e as CliError).code).toBe('USAGE')
      expect((e as CliError).message).toContain('nope')
    }
  })
})

describe('resolveDbPath', () => {
  it('prefers --db, then env, then config default', () => {
    expect(resolveDbPath(parseArgs(['x', '--db', 'a.db']), {})).toBe('a.db')
    expect(resolveDbPath(parseArgs(['x']), { DOUXIA_DB_PATH: 'env.db' })).toBe('env.db')
    const def = resolveDbPath(parseArgs(['x']), {})
    expect(def.endsWith('douxia.db')).toBe(true)
  })
})

describe('output envelopes', () => {
  it('emitResult json emits ok envelope with data', () => {
    const io = memoryIo()
    emitResult(io, true, 'list', { total: 0 }, () => '(none)')
    const env = JSON.parse(io.outText) as JsonEnvelope
    expect(env.ok).toBe(true)
    expect(env.command).toBe('list')
    expect(env.data).toEqual({ total: 0 })
    expect(env.error).toBeUndefined()
  })

  it('emitResult with failure emits ok=false plus data', () => {
    const io = memoryIo()
    emitResult(io, true, 'export', { files: [1] }, () => 'x', { code: 'IO', message: 'boom' })
    const env = JSON.parse(io.outText) as JsonEnvelope
    expect(env.ok).toBe(false)
    expect(env.data).toEqual({ files: [1] })
    expect(env.error).toEqual({ code: 'IO', message: 'boom' })
  })

  it('emitError maps usage to exit 2 and others to 1', () => {
    const io = memoryIo()
    expect(emitError(io, true, 'cli', new CliError('USAGE', 'bad'))).toBe(2)
    const env = JSON.parse(io.outText) as JsonEnvelope
    expect(env.ok).toBe(false)
    expect(env.error?.code).toBe('USAGE')
    expect(emitError(memoryIo(), false, 'cli', new Error('x'))).toBe(1)
  })

  it('human mode writes payload to out and errors to err', () => {
    const io = memoryIo()
    emitResult(io, false, 'list', {}, () => 'rows')
    emitError(io, false, 'cli', new CliError('DB', 'nope'))
    expect(io.outText).toContain('rows')
    expect(io.errText).toContain('error [DB]: nope')
  })
})

describe('normalizeSidebar', () => {
  it('accepts a plain array', () => {
    const r = normalizeSidebar([{ id: 'a', title: 'A' }])
    expect(r.items).toHaveLength(1)
    expect(r.projectGroups).toEqual([])
  })

  it('accepts {items, projectGroups} (yuanbao shape)', () => {
    const r = normalizeSidebar({ items: [{ id: 'a', title: 'A' }], projectGroups: [{ name: 'G', start: 0, count: 1 }] })
    expect(r.items).toHaveLength(1)
    expect(r.projectGroups).toHaveLength(1)
  })

  it('returns empty on null/garbage', () => {
    expect(normalizeSidebar(null)).toEqual({ items: [], projectGroups: [] })
    expect(normalizeSidebar('x')).toEqual({ items: [], projectGroups: [] })
    expect(normalizeSidebar({ items: 'bad' })).toEqual({ items: [], projectGroups: [] })
  })
})

describe('captureExpr', () => {
  it('builds an expression invoking the named capture function', () => {
    const expr = captureExpr('scrapeCurrentConversation')
    expect(expr).toContain('__douxiaCapture')
    expect(expr).toContain('scrapeCurrentConversation')
  })
})

describe('runCli envelope paths (no DB)', () => {
  it('bare invocation prints help and exits 0', async () => {
    const io = memoryIo()
    const code = await runCli([], io)
    expect(code).toBe(0)
    expect(io.outText).toContain('Usage:')
  })

  it('--help prints help and exits 0', async () => {
    const io = memoryIo()
    const code = await runCli(['--help', '--json'], io)
    expect(code).toBe(0)
    const env = JSON.parse(io.outText) as JsonEnvelope
    expect(env.ok).toBe(true)
    expect(env.command).toBe('help')
  })

  it('list --help shows list-specific help', async () => {
    const io = memoryIo()
    const code = await runCli(['list', '--help'], io)
    expect(code).toBe(0)
    expect(io.outText).toContain('--page-size')
  })

  it('--help before a command keeps the command as the help topic', async () => {
    const io = memoryIo()
    const code = await runCli(['--help', 'list', '--json'], io)
    expect(code).toBe(0)
    const env = JSON.parse(io.outText) as JsonEnvelope
    expect(env.ok).toBe(true)
    expect((env.data as { topic: string }).topic).toBe('list')
    expect((env.data as { text: string }).text).toContain('--page-size')
  })

  it('aggregate is a known command aliasing export help', async () => {
    const io = memoryIo()
    const code = await runCli(['help', 'aggregate'], io)
    expect(code).toBe(0)
    expect(io.outText).toContain('--vendor')
    expect(io.outText).toContain('aggregate')
  })

  it('unknown command -> usage error, exit 2, json envelope', async () => {
    const io = memoryIo()
    const code = await runCli(['bogus', '--json'], io)
    expect(code).toBe(2)
    const env = JSON.parse(io.outText) as JsonEnvelope
    expect(env.ok).toBe(false)
    expect(env.error?.code).toBe('USAGE')
    expect(env.error?.message).toContain('unknown command')
  })

  it('help with unknown topic exits 2', async () => {
    const io = memoryIo()
    const code = await runCli(['help', 'nope'], io)
    expect(code).toBe(2)
  })

  it('--json=0 is treated as human mode (flagBool vocabulary)', async () => {
    const io = memoryIo()
    const code = await runCli(['bogus', '--json=0'], io)
    expect(code).toBe(2)
    expect(io.errText).toContain('unknown command')
    expect(io.outText).not.toContain('"ok"')
  })
})

describe('computeImportFailure', () => {
  it('clean results produce no failure', () => {
    const r = computeImportFailure([{ vendor: 'doubao', ok: true, imported: 2, failed: [] }])
    expect(r.failed).toHaveLength(0)
    expect(r.failure).toBeUndefined()
  })

  it('a failed vendor keeps its error code and flips the envelope', () => {
    const r = computeImportFailure([
      { vendor: 'doubao', ok: true, imported: 1, failed: [] },
      { vendor: 'gpt', ok: false, code: 'AUTH', error: 'no state' }
    ])
    expect(r.failed).toHaveLength(1)
    expect(r.failure?.code).toBe('AUTH')
    expect(r.failure?.message).toContain('1/2')
    expect(r.failure?.message).toContain('gpt')
  })

  it('per-conversation failures inside an ok vendor also flip to failure', () => {
    const r = computeImportFailure([
      { vendor: 'doubao', ok: true, imported: 1, failed: [{ id: 'x', title: 'T', reason: 'boom' }] }
    ])
    expect(r.failed).toHaveLength(1)
    expect(r.failure?.code).toBe('IO')
    expect(r.failure?.message).toContain('1 conversation(s) failed')
    expect(r.failure?.message).toContain('T')
  })
})

describe('conversation export rendering', () => {
  const conv = {
    id: 'conv-1',
    title: '标题/测试: A|B',
    vendor: 'doubao',
    source_url: 'https://www.doubao.com/chat/x',
    created_at: '2026-01-02 03:04:05',
    updated_at: '2026-01-02 03:04:05',
    message_count: 2,
    messages: [
      { role: 'user' as const, content: '你好' },
      { role: 'assistant' as const, content: '你好！' }
    ]
  }

  it('sanitizeFilename strips path separators and illegal chars', () => {
    expect(sanitizeFilename('a/b\\c:d*e?f"g<h>i|j')).not.toMatch(/[\\/:*?"<>|]/)
  })

  it('markdown contains title, timestamps, roles and content', () => {
    const md = conversationToMarkdown(conv)
    expect(md).toContain('# 标题/测试: A|B')
    expect(md).toContain('创建时间: 2026-01-02 03:04:05')
    expect(md).toContain('🧑 提问')
    expect(md).toContain('🤖 回答')
    expect(md).toContain('你好')
  })
})
