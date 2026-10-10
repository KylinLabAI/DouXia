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

  it('redacts every key of the KylinMask logger-v1 profile (single source), case-insensitively and nested', () => {
    // M6: the deny-list is single-sourced from the KylinMask SDK profile —
    // assert the full vendored profile, not a local copy of the key list.
    // SDK builds that don't bundle profiles/ (the store-linked ts slot at
    // v0.1.0-rc4) fall back to the logger's built-in mirror list — the same
    // list the runtime redaction uses — so coverage is asserted either way.
    let keys: string[]
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const profile = require('@kylinlab/kylinmask/profiles/logger-v1.json')
      keys = profile.structured.key_denylist
    } catch {
      keys = [...L.FALLBACK_KEY_DENYLIST]
    }
    expect(keys.length).toBeGreaterThanOrEqual(10)
    const fields: Record<string, unknown> = {}
    for (const k of keys) fields[k] = `secret-${k}`
    fields.Ok = 'keep-me'
    fields.Nested = { Token: 'secret-token', visible: 1 }
    L.info('test-comp', 'profile keys', fields)
    const rec = lastEntry()
    const f = rec.fields as Record<string, unknown>
    for (const k of keys) expect(f[k]).toBe('***')
    expect(f.Ok).toBe('keep-me')
    expect((f.Nested as Record<string, unknown>).Token).toBe('***')
    expect((f.Nested as Record<string, unknown>).visible).toBe(1)
  })
})

describe('fail-closed fallback masking (§6.3, engine unavailable)', () => {
  it('masks deny-listed keys to "***" in the main process and never emits a secret literal', () => {
    // Simulate the KylinMask native engine failing to load (e.g. macOS release
    // build shipping a Windows-only prebuilt .node). The main process must
    // fail closed via the built-in deny-list instead of passing secrets through.
    const secret = 'SUPER-SECRET-LITERAL'
    ;(L as unknown as { _setMaskEngineUnavailableForTests: (u: boolean) => void })
      ._setMaskEngineUnavailableForTests(true)
    try {
      L.info('test-comp', 'engine unavailable', {
        password: secret,
        email: secret,
        Nested: { api_key: secret, Token: secret, keep: 'visible' },
        deeper: { deeper: { token: secret } },
        ok: 'keep-me',
      })
      const rec = lastEntry()
      const f = rec.fields as Record<string, unknown>
      // Top-level + nested deny-listed keys masked (case-insensitive).
      expect(f.password).toBe('***')
      expect(f.email).toBe('***')
      expect((f.Nested as Record<string, unknown>).api_key).toBe('***')
      expect((f.Nested as Record<string, unknown>).Token).toBe('***')
      expect((f.deeper as Record<string, unknown>).deeper).toEqual({ token: '***' })
      // Non-deny-listed fields survive.
      expect(f.ok).toBe('keep-me')
      expect((f.Nested as Record<string, unknown>).keep).toBe('visible')
      // Fail closed: the secret literal never reaches the sink.
      expect(JSON.stringify(rec.fields)).not.toContain(secret)
      // One-time console.error notes the fallback is active.
      expect(console.error).toHaveBeenCalled()
    } finally {
      ;(L as unknown as { _setMaskEngineUnavailableForTests: (u: boolean) => void })
        ._setMaskEngineUnavailableForTests(false)
    }
  })

  it('breaks cycles and replaces depth-cap values with a placeholder (no original references leak)', () => {
    const secret = 'SUPER-SECRET-CYCLIC'
    ;(L as unknown as { _setMaskEngineUnavailableForTests: (u: boolean) => void })
      ._setMaskEngineUnavailableForTests(true)
    try {
      // Cycle-safe stringify — JSON.stringify alone would throw on any leaked
      // live reference, so use it to prove the masked copy is cycle-free.
      const cycleSafe = (v: unknown): string => {
        const seen = new Set<unknown>()
        return JSON.stringify(v, (_k, x) => {
          if (x && typeof x === 'object') {
            if (seen.has(x)) return '[circular]'
            seen.add(x)
          }
          return x
        })
      }

      // 1) Cyclic object carrying a deny-listed key, logged via redact() in
      //    main-process fallback mode.
      const cyclic: Record<string, unknown> = { ok: 'visible', password: secret }
      cyclic.self = cyclic
      const base = L.exportRing().length
      L.info('test-comp', 'cyclic fallback', { cfg: cyclic })
      const entries = since(base)
      expect(entries.length).toBe(1)
      // The masked copy is fully serializable — plain stringify must not throw.
      const rec = JSON.parse(entries[0])
      const cfg = (rec.fields as Record<string, unknown>).cfg as Record<string, unknown>
      expect(cfg.password).toBe('***')
      expect(cfg.ok).toBe('visible')
      // The cycle is broken with the placeholder, not the original reference.
      expect(cfg.self).toBe('…')
      expect(cycleSafe(rec.fields)).not.toContain(secret)

      // 2) Depth-cap boundary: a chain nested deeper than the 64-level cap
      //    ends in the placeholder instead of the original object reference.
      let deep: Record<string, unknown> = { password: secret }
      for (let i = 0; i < 70; i++) deep = { child: deep }
      L.info('test-comp', 'deep fallback', { deep })
      const rec2 = lastEntry()
      let node: unknown = (rec2.fields as Record<string, unknown>).deep
      let hops = 0
      while (node && typeof node === 'object' && (node as Record<string, unknown>).child !== undefined) {
        node = (node as Record<string, unknown>).child
        hops++
      }
      // The walk ends at the placeholder before ever reaching the secret object.
      expect(node).toBe('…')
      expect(hops).toBeLessThan(70)
      expect(JSON.stringify(rec2.fields)).not.toContain(secret)
      expect(console.error).toHaveBeenCalled()
    } finally {
      ;(L as unknown as { _setMaskEngineUnavailableForTests: (u: boolean) => void })
        ._setMaskEngineUnavailableForTests(false)
    }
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
