/**
 * Regression tests for TODO-004 — the L0 file sink must actually persist records.
 *
 * `writeSink()` used to call pino's level method detached (`fn(rest, message)`),
 * so `this` was undefined inside pino and the very first buffered record threw
 * "Cannot read properties of undefined (reading 'Symbol(pino.msgPrefix)')".
 * Because `initLogger` flushes its buffer inside its own try, the throw marked
 * the sink failed forever: the rotating file stayed 0 bytes and every forwarded
 * renderer/preload record was dropped with "(sink failed, dropping forwarded
 * log)".
 */
import { describe, it, expect, afterAll } from 'vitest'
import { join } from 'path'
import { mkdtempSync, readdirSync, readFileSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import * as L from '../src/shared/logger'

const logDir = mkdtempSync(join(tmpdir(), 'douxia-logger-sink-'))

afterAll(() => {
  rmSync(logDir, { recursive: true, force: true })
})

/** Everything the sink has written so far. */
function sinkContents(): string {
  return readdirSync(logDir)
    .map((f) => readFileSync(join(logDir, f), 'utf8'))
    .join('\n')
}

/** Wait for the async SonicBoom stream to flush instead of sleeping blindly. */
async function waitForSinkContent(needle: string): Promise<string> {
  const deadline = Date.now() + 8000
  let contents = sinkContents()
  while (!contents.includes(needle) && Date.now() < deadline) {
    await new Promise((r) => setTimeout(r, 100))
    contents = sinkContents()
  }
  return contents
}

describe('L0 file sink (pino-roll)', () => {
  it('comes up ready and reports a healthy status', async () => {
    // `level` exercises the exact path that used to break: configureLogLevel()
    // buffers a record before the sink exists, and initLogger flushes it.
    await L.initLogger({ logDir, level: 'INFO' })
    expect(L.getSinkStatus()).toEqual({ ready: true, failed: false })
  })

  it('persists records buffered before the sink was ready', async () => {
    expect(await waitForSinkContent('log level set to INFO')).toContain('log level set to INFO')
  })

  it('persists records written after the sink is ready', async () => {
    L.info('sink-test', 'hello sink', { marker: 'TODO-004' })
    const contents = await waitForSinkContent('hello sink')
    expect(contents).toContain('hello sink')
    expect(contents).toContain('TODO-004')
  })

  it('persists forwarded renderer/preload envelopes instead of dropping them', async () => {
    L.forward({
      timestamp: new Date().toISOString(),
      level: 'INFO',
      service: 'douxia-app',
      trace_id: 'no-trace',
      span_id: null,
      device_id: 'unknown',
      logger: 'yuanbao-capture',
      message: 'Preload script loaded',
      fields: {},
    })
    expect(await waitForSinkContent('Preload script loaded')).toContain('Preload script loaded')
  })
})
