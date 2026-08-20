/**
 * Unit tests for the DouXia unified logger (contract §2 / §3 / §5 / §6 / §10).
 *
 * Runs under vitest in a Node environment. We exercise the pure envelope /
 * gating / checkpoint / scenario logic via the in-memory ring (no file sink).
 */
import { describe, it, expect, beforeEach, afterEach, vi } from 'vitest'
import * as L from '../src/shared/logger'

// Silence console output from the browser sink while keeping the ring functional.
beforeEach(() => {
  vi.spyOn(console, 'log').mockImplementation(() => {})
  vi.spyOn(console, 'warn').mockImplementation(() => {})
  vi.spyOn(console, 'error').mockImplementation(() => {})
})

afterEach(() => {
  vi.restoreAllMocks()
  L.configureLogLevel('INFO')
})

/** Last ring entry parsed as an object. */
function lastEntry(): Record<string, unknown> {
  const ring = L.exportRing()
  expect(ring.length).toBeGreaterThan(0)
  return JSON.parse(ring[ring.length - 1])
}

/** Ring entries appended since the given baseline length. */
function since(baseline: number): string[] {
  return L.exportRing().slice(baseline)
}

describe('logger envelope', () => {
  it('emits the mandatory contract envelope fields', () => {
    L.info('test-comp', 'hello world', { k: 'v' })
    const rec = lastEntry()
    expect(rec.timestamp).toBeTruthy()
    expect(rec.level).toBe('INFO')
    expect(rec.service).toBe('douxia-app')
    expect(rec.trace_id).toBeTruthy()
    expect(rec.device_id).toBeTruthy()
    expect(rec.logger).toBe('test-comp')
    expect(rec.message).toBe('hello world')
    expect((rec.fields as Record<string, unknown>).k).toBe('v')
  })

  it('redacts deny-listed field names at the sink', () => {
    L.info('test-comp', 'sensitive', {
      password: 'secret1',
      api_key: 'secret2',
      phone: '13800000000',
      ok: 'keep-me'
    })
    const rec = lastEntry()
    const f = rec.fields as Record<string, unknown>
    expect(f.password).toBe('***')
    expect(f.api_key).toBe('***')
    expect(f.phone).toBe('***')
    expect(f.ok).toBe('keep-me')
  })
})

describe('level gating (§2 / §6.4)', () => {
  it('skips lines below the configured minimum level', () => {
    const base = L.exportRing().length
    L.configureLogLevel('WARN')
    L.info('test-comp', 'should be dropped')
    L.warn('test-comp', 'should be kept')
    const newEntries = since(base)
    const warns = newEntries.filter((l) => JSON.parse(l).level === 'WARN')
    const infos = newEntries.filter((l) => JSON.parse(l).level === 'INFO')
    expect(warns.length).toBeGreaterThan(0)
    expect(infos.length).toBe(0)
  })

  it('exposes trace/detail helpers mapping to TRACE', () => {
    const base = L.exportRing().length
    L.configureLogLevel('TRACE')
    L.detail('test-comp', 'detail line')
    L.trace('test-comp', 'trace line')
    const traces = since(base).filter((l) => JSON.parse(l).level === 'TRACE')
    expect(traces.length).toBeGreaterThanOrEqual(2)
  })
})

describe('errorWithStack (§6.1)', () => {
  it('records full stack and an error code', () => {
    const err = new Error('boom')
    L.errorWithStack('test-comp', 'operation failed', err, 'DB_ERROR')
    const rec = lastEntry()
    expect(rec.level).toBe('ERROR')
    const f = rec.fields as Record<string, unknown>
    expect(f.error_code).toBe('DB_ERROR')
    expect(String(f.stack)).toContain('boom')
    expect(String(f.stack)).toContain('at ')
  })
})

describe('checkpoint (§5)', () => {
  it('emits enter/exit with duration and step name', () => {
    const base = L.exportRing().length
    L.configureLogLevel('TRACE')
    L.checkpoint('test-comp', { step: 'step-1', action: 'enter' })
    L.checkpoint('test-comp', { step: 'step-1', action: 'exit', result: 'success', durationMs: 12 })
    const checkpoints = since(base)
      .map((l) => JSON.parse(l))
      .filter((r) => (r.fields as Record<string, unknown>).step)
    const exit = checkpoints.find((r) => (r.fields as Record<string, unknown>).action === 'exit')
    expect(checkpoints.length).toBeGreaterThanOrEqual(2)
    expect((exit.fields as Record<string, unknown>).duration_ms).toBe(12)
  })
})

describe('scenario helpers (§10)', () => {
  it('injects scenario_id/run_id/step_id into every log in the scenario', () => {
    const base = L.exportRing().length
    L.configureLogLevel('TRACE')
    L.scenarioStart('import-test-flow', { scenarioName: 'test import' })
    L.scenarioStep('test-comp', 'import.sidebar', { vendor: 'doubao' })
    L.scenarioStepEnd('test-comp', 'import.sidebar', 'success', 5)
    L.scenarioEnd('test-comp', { totalSteps: 1, passed: 1, failed: 0, durationMs: 5, failedSteps: [] })

    const entries = since(base).map((l) => JSON.parse(l))
    // All scenario lines share the same scenario_id + run_id.
    const scenarioLines = entries.filter((r) => r.scenario_id === 'import-test-flow')
    expect(scenarioLines.length).toBeGreaterThanOrEqual(3)
    for (const line of scenarioLines) {
      expect(line.run_id).toBeTruthy()
    }
    const stepLine = scenarioLines.find((r) => r.step_id === 'import.sidebar')
    expect(stepLine).toBeTruthy()
    // Summary line must exist with scenario.result shape.
    const summary = entries.find((r) => String(r.message).includes('scenario.result'))
    expect(summary).toBeTruthy()
    expect((summary.fields as Record<string, unknown>).totalSteps).toBe(1)
    expect(summary.run_id).toBeTruthy()
  })
})

describe('trace propagation helpers (§3.2)', () => {
  it('round-trips a 32-hex trace id through headers', () => {
    const headers: Record<string, string> = {}
    L.traceToHeaders(headers, 'a'.repeat(32))
    expect(headers[L.TRACE_HEADER]).toBe('a'.repeat(32))
    const back = L.traceFromHeaders(headers)
    expect(back).toBe('a'.repeat(32))
  })

  it('rejects malformed trace ids from headers', () => {
    const headers: Record<string, string> = { [L.TRACE_HEADER]: 'not-a-hex-id' }
    expect(L.traceFromHeaders(headers)).toBeNull()
  })
})
