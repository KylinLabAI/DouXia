/**
 * DouXia unified logger (TypeScript, Electron app).
 *
 * Contract: unified-logging-contract — L0 local rotating JSON envelope.
 *
 * Main process (Node available) writes rotating JSON files via pino + pino-roll.
 * Renderer / preload forward full envelopes via IPC (`log:forward`) so every log
 * line lands in the same file sink with identical envelope shape.
 *
 * Level gating (§2 / §6.4): the effective minimum level is configurable at
 * runtime via configureLogLevel(); production defaults to INFO, debug/detail
 * closed unless temporarily opened.
 *
 * Redaction fail-closed policy (§6.3): the main process (where writeSink
 * persists records to the file sink) must NEVER emit unmasked deny-listed
 * fields. If the KylinMask native engine cannot load (e.g. a platform without
 * a matching prebuilt binary), main-process redact() falls back to a minimal
 * built-in deny-list mask ("***") instead of passing fields through.
 * Renderer/preload keep pass-through semantics — a documented tradeoff, since
 * the main-process sink re-redacts every forwarded record in forward() →
 * writeSink().
 */

const SERVICE = "douxia-app";

// Sink redaction deny-list (contract §6.3) is single-sourced from the
// KylinMask SDK's logger-v1 profile (see loadMaskEngine below). The only local
// copy of the key list is the minimal FALLBACK deny-list below, used solely
// when the engine cannot load in the main process (fail-closed; migration M6).

const RING_SIZE = 500;
const ring: string[] = [];

// ── Level gating (severity ranking, §2.1 / §6.4) ───────────────────────────
const LEVEL_RANK: Record<string, number> = {
  TRACE: 0, DEBUG: 1, INFO: 2, WARN: 3, ERROR: 4, FATAL: 5,
};
let minLevel = "INFO";

/** Envelope shape — must match the unified-logging-contract §3.1. */
export interface Envelope {
  timestamp: string;
  level: string;
  service: string;
  trace_id: string;
  span_id: string | null;
  device_id: string;
  logger: string;
  message: string;
  fields: Record<string, unknown>;
  scenario_id?: string;
  scenario_name?: string;
  run_id?: string;
  step_id?: string | null;
}

let traceId = "no-trace";
let deviceId: string | null = null;

/** Renderer/preload forwarder — set via setForwarder() to bridge to main. */
let forwarder: ((rec: Envelope) => void) | null = null;

/** Active scenario context (contract §10). */
interface ScenarioCtx {
  scenarioId: string;
  scenarioName?: string;
  runId: string;
  stepId: string | null;
}
let scenarioCtx: ScenarioCtx | null = null;

function shortHost(): string {
  try {
    // Lazily resolve so the renderer/browser bundle never statically imports "os".
    const osMod = typeof require === "function" ? require("os") : undefined;
    const host = osMod?.hostname?.() ?? "unknown";
    return host.split(".")[0] || "unknown";
  } catch {
    return "unknown";
  }
}

function loadDeviceId(): string {
  if (deviceId) return deviceId;
  const raw = shortHost();
  // Renderer/browser env has no require() — fall back to a stable placeholder
  // instead of throwing ReferenceError on every log call.
  if (typeof require !== "function") {
    deviceId = "unknown";
    return deviceId;
  }
  try {
    // Contract: sha256(short hostname)[:16] (matches Python / Rust / Dart).
    const { createHash } = require("crypto");
    deviceId = createHash("sha256").update(raw).digest("hex").slice(0, 16);
  } catch {
    deviceId = "unknown";
  }
  // Narrow through a local: module-level narrowing is invalidated by try/catch.
  const id: string = deviceId ?? "unknown";
  deviceId = id;
  return id;
}

export function setTraceId(id: string | null): void {
  // Accept null/empty → reset; otherwise only accept well-formed 32-hex ids so they survive
  // traceFromHeaders() validation downstream (same rule as TRACE_RE).
  if (!id) {
    traceId = "no-trace";
    return;
  }
  const v = String(id).trim();
  traceId = TRACE_RE.test(v) ? v : "no-trace";
}
export function getTraceId(): string {
  return traceId;
}

// Header used to propagate the trace across process / service boundaries.
export const TRACE_HEADER = "X-Trace-Id";

const TRACE_RE = /^[0-9a-f]{32}$/;

/** Read an incoming trace id from response/request headers. Returns null if absent/invalid.
 *  Canonical header casing is "X-Trace-Id" (case-insensitive per Fetch spec for Headers;
 *  plain-object callers must use this exact casing). */
export function traceFromHeaders(headers: Headers | Record<string, string>): string | null {
  const raw = headers instanceof Headers ? headers.get(TRACE_HEADER) : headers[TRACE_HEADER];
  if (!raw) return null;
  const v = String(raw).trim();
  return TRACE_RE.test(v) ? v : null;
}

/** Write a trace id onto outgoing headers. Pure helper: does NOT mutate module-global traceId.
 *  @param id explicit trace id to use; if omitted the current traceId is used, and when that is
 *            "no-trace" a fresh one is generated locally (without side effects on module state). */
export function traceToHeaders(headers: Headers | Record<string, string>, id?: string): string {
  const tid = id ?? (traceId !== "no-trace" ? traceId : cryptoRandomTrace());
  if (headers instanceof Headers) headers.set(TRACE_HEADER, tid);
  else (headers as Record<string, string>)[TRACE_HEADER] = tid;
  return tid;
}

export function cryptoRandomTrace(): string {
  // Prefer Web Crypto (available in browser/renderer and modern Node).
  const wc: Crypto | undefined = globalThis.crypto;
  if (wc && typeof wc.getRandomValues === "function") {
    const b = new Uint8Array(16);
    wc.getRandomValues(b);
    return Array.from(b).map((x) => x.toString(16).padStart(2, "0")).join("");
  }
  // Fallback to Node crypto only when require is available (main/preload).
  if (typeof require === "function") {
    try {
      return require("crypto").randomBytes(16).toString("hex");
    } catch {
      /* fall through to fallback id below */
    }
  }
  // Last-resort deterministic-ish fallback; never throws to callers.
  return "00000000000000000000000000000000";
}

/** fetch wrapper that propagates the active trace id via X-Trace-Id and records it on the response. */
export async function fetchWithTrace(input: RequestInfo | URL, init: RequestInit = {}): Promise<Response> {
  const headers = new Headers(init.headers);
  // Decide the trace id for THIS request: reuse the active one, else mint a fresh local id.
  // We do NOT adopt the server's echoed X-Trace-Id — the client owns the trace and sends it
  // downstream; the server must not reassign our process-level traceId.
  let outgoing = traceId;
  if (outgoing === "no-trace") {
    outgoing = cryptoRandomTrace();
    setTraceId(outgoing); // explicit bind so this request's logs carry the id
  }
  traceToHeaders(headers, outgoing);
  const res = await fetch(input as any, { ...init, headers });
  // Read server's id (if echoed) only as an observation, never overwrite our traceId.
  const serverTid = traceFromHeaders(res.headers);
  if (serverTid && serverTid !== outgoing) {
    info("net", `server echoed trace id ${serverTid} for downstream ${outgoing}`, {
      server_span_id: serverTid,
    });
  }
  return res;
}

// ── KylinMask sink redaction (contract §6.3, migration M6) ─────────────────
// Deny-list masking is delegated to the KylinMask SDK engine, created from its
// logger-v1 profile (key_denylist + "***" value mask, case-insensitive key
// match, recursive). The native engine loads only where require() exists
// (main / preload).
//
// Fail-closed policy: in the main process (where writeSink persists records),
// an unavailable engine must NOT degrade to pass-through — redact() falls back
// to the minimal built-in deny-list mask below. Renderer/preload pass fields
// through (documented tradeoff): the main-process sink re-redacts every
// forwarded record in forward() → writeSink().
type KylinMaskEngine = { maskJson(json: string): string };

let maskEngine: KylinMaskEngine | null = null;
let maskEngineTried = false;

// Minimal built-in fallback deny-list (mirrors @kylinlab/kylinmask
// profiles/logger-v1.json structured.key_denylist; keep in sync). Used ONLY
// when the native engine cannot load, so the main process still fails closed.
// Exported for tests: SDK builds that don't bundle the profile assert against
// this list so redaction coverage stays single-source-verified either way.
export const FALLBACK_KEY_DENYLIST = [
  "password",
  "token",
  "authorization",
  "secret",
  "cookie",
  "ssn",
  "id_card",
  "phone",
  "email",
  "api_key",
];
const FALLBACK_KEY_RE = new RegExp(`^(?:${FALLBACK_KEY_DENYLIST.join("|")})$`, "i");
const FALLBACK_MASK = "***";
// Depth cap mirrors the profile's max_depth. Values at the cap boundary are
// replaced with a placeholder (never the original reference) and a seen-set
// breaks cycles during the recursive walk, so the masked copy is always
// plain-serializable — a cyclic object carrying deny-listed keys can never
// leak through the sink's stringifier.
const FALLBACK_MAX_DEPTH = 64;
const FALLBACK_DEPTH_PLACEHOLDER = "…";

/** True where records can be persisted to the file sink (Electron main or
 *  plain Node). Renderer/preload (process.type === "renderer") and browser
 *  bundles (no require) are passthrough contexts. */
function isMainProcessNode(): boolean {
  if (typeof require !== "function") return false;
  try {
    const t: string | undefined =
      typeof process !== "undefined" ? (process as { type?: string }).type : undefined;
    // Electron main: "browser". Plain Node (unit tests, tooling): undefined.
    return t === "browser" || t == null;
  } catch {
    return false;
  }
}

function fallbackMaskValue(value: unknown, depth: number, seen: Set<object>): unknown {
  // Depth-cap boundary: return a placeholder, never the original reference —
  // a cyclic original could otherwise reach the sink's stringifier and leak.
  if (depth <= 0) return FALLBACK_DEPTH_PLACEHOLDER;
  if (Array.isArray(value)) return value.map((v) => fallbackMaskValue(v, depth - 1, seen));
  if (value && typeof value === "object") {
    // Break cycles defensively: re-encountering an in-progress object means
    // the structure is cyclic — replace it with the placeholder.
    if (seen.has(value)) return FALLBACK_DEPTH_PLACEHOLDER;
    seen.add(value);
    const out: Record<string, unknown> = {};
    for (const [k, v] of Object.entries(value as Record<string, unknown>)) {
      out[k] = FALLBACK_KEY_RE.test(k) ? FALLBACK_MASK : fallbackMaskValue(v, depth - 1, seen);
    }
    seen.delete(value);
    return out;
  }
  return value;
}

function fallbackRedact(fields: Record<string, unknown>): Record<string, unknown> {
  return fallbackMaskValue(fields, FALLBACK_MAX_DEPTH, new Set()) as Record<string, unknown>;
}

let fallbackWarned = false;

/**
 * @internal Test hook — simulate the KylinMask native engine failing to load
 * (exercises the main-process fail-closed fallback). Pass `false` to reset
 * module state so the engine is loaded again on the next redact().
 */
export function _setMaskEngineUnavailableForTests(unavailable: boolean): void {
  if (unavailable) {
    maskEngineTried = true;
    maskEngine = null;
    fallbackWarned = false;
  } else {
    maskEngineTried = false;
    maskEngine = null;
    fallbackWarned = false;
  }
}

function loadMaskEngine(): KylinMaskEngine | null {
  if (maskEngineTried) return maskEngine;
  maskEngineTried = true;
  if (typeof require !== "function") return maskEngine;
  try {
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const km = require("@kylinlab/kylinmask");
    // eslint-disable-next-line @typescript-eslint/no-var-requires
    const profile = require("@kylinlab/kylinmask/profiles/logger-v1.json");
    maskEngine = new km.Engine(JSON.stringify(profile));
  } catch (err) {
    // Surface but never break the app. Where records are persisted (main
    // process) redact() fails closed via fallbackRedact(); renderer/preload
    // pass through and rely on the main-process sink re-redaction.
    try {
      console.error("[logger] KylinMask engine unavailable:", (err as Error)?.message ?? err);
    } catch {
      /* ignore */
    }
    maskEngine = null;
  }
  return maskEngine;
}

function redact(fields: Record<string, unknown>): Record<string, unknown> {
  const engine = loadMaskEngine();
  if (!engine) {
    // Fail closed in the main process: never persist unmasked deny-listed
    // fields, even without the native engine.
    if (isMainProcessNode()) {
      if (!fallbackWarned) {
        fallbackWarned = true;
        try {
          console.error(
            "[logger] KylinMask engine unavailable — fail-closed fallback masking active (built-in deny-list → \"***\")",
          );
        } catch {
          /* ignore */
        }
      }
      return fallbackRedact(fields);
    }
    return fields;
  }
  try {
    return JSON.parse(engine.maskJson(JSON.stringify(fields))) as Record<string, unknown>;
  } catch (err) {
    // Fail closed: if the fields cannot be structurally masked (e.g. values
    // that don't JSON-encode), drop them rather than risk leaking secrets.
    try {
      console.error("[logger] KylinMask maskJson failed, dropping fields:", (err as Error)?.message ?? err);
    } catch {
      /* ignore */
    }
    return {};
  }
}

/** Sink-layer mandatory redaction (contract §6.3) — always applied, independent of call sites. */
function redactRecord(rec: Envelope): Envelope {
  if (rec.fields && typeof rec.fields === "object") rec.fields = redact(rec.fields);
  return rec;
}

function buildRecord(
  level: string,
  component: string,
  message: string,
  fields: Record<string, unknown>,
): Envelope {
  const rec: Envelope = {
    timestamp: new Date().toISOString(),
    level,
    service: SERVICE,
    trace_id: traceId,
    span_id: null,
    device_id: loadDeviceId(),
    logger: component,
    message,
    fields: redact(fields),
  };
  // Scenario metadata enters the envelope (§10.1).
  if (scenarioCtx) {
    rec.scenario_id = scenarioCtx.scenarioId;
    if (scenarioCtx.scenarioName) rec.scenario_name = scenarioCtx.scenarioName;
    rec.run_id = scenarioCtx.runId;
    rec.step_id = scenarioCtx.stepId;
  }
  return rec;
}

/** Level gate (§2 / §6.4): skip lines below the current minimum level. */
function shouldLog(level: string): boolean {
  return LEVEL_RANK[level] >= LEVEL_RANK[minLevel];
}

function trimRing(): void {
  if (ring.length > RING_SIZE) ring.splice(0, ring.length - RING_SIZE);
}

// ---- Browser / renderer target (no node filesystem) -----------------------
function browserLog(
  level: "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR" | "FATAL",
  component: string,
  message: string,
  fields: Record<string, unknown> = {},
): void {
  // A logger defect must NEVER break application logic.
  let line: string;
  try {
    line = JSON.stringify(buildRecord(level, component, message, fields));
  } catch (err) {
    line = JSON.stringify({
      timestamp: new Date().toISOString(),
      level: "ERROR",
      service: SERVICE,
      trace_id: traceId,
      span_id: null,
      device_id: "unknown",
      logger: "logger",
      message: `buildRecord failed: ${(err as Error)?.message ?? err}`,
      fields: {},
    });
  }
  ring.push(line);
  trimRing();
  const fn = level === "ERROR" || level === "FATAL" ? console.error
    : level === "WARN" ? console.warn : console.log;
  try {
    fn(line);
  } catch {
    /* console may be unavailable in exotic environments */
  }
}

// ---- Node / main process target (pino-roll rotating JSON) ------------------
let pinoLogger: any = null;
let fileSinkReady = false;
let fileSinkFailed = false;
let initPromise: Promise<void> | null = null;
const pending: Envelope[] = [];

function toPinoLevel(level: string): string {
  return level.toLowerCase();
}

/**
 * Initialize the file sink (pino + pino-roll, rotating JSON).
 * Only meaningful in the Electron main process; renderer/preload never call it.
 * Logs emitted before the sink is ready are buffered in `pending` and flushed
 * once ready — no startup logs are lost (§4).
 */
export async function initLogger(opts: { logDir: string; level?: string }): Promise<void> {
  if (initPromise) return initPromise;
  initPromise = (async () => {
    try {
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const pino = require("pino");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const path = require("path");
      // eslint-disable-next-line @typescript-eslint/no-var-requires
      const fs = require("fs");
      // Log dir must come from the centralized paths module (paths.ts); a missing
      // value cannot fall back to a hardcoded literal — callers (main/index.ts)
      // always pass the resolved log dir.
      const logDir = opts.logDir;
      fs.mkdirSync(logDir, { recursive: true });
      if (opts.level) configureLogLevel(opts.level);

      // pino-roll v1.x is async — returns Promise<SonicBoom>.
      const stream = await require("pino-roll")({
        file: path.join(logDir, `${SERVICE}-`),
        freq: "daily",
        size: "10M",
        maxFiles: 20,
        mkdir: true,
      });
      pinoLogger = pino(
        {
          level: toPinoLevel(minLevel),
          // Emit the contract envelope verbatim: no pid/hostname, our own timestamp field.
          base: undefined,
          timestamp: false,
          messageKey: "message",
          formatters: {
            level: (label: string) => ({ level: label.toUpperCase() }),
          },
        },
        stream,
      );
      fileSinkReady = true;
      // Flush logs buffered during async sink init.
      const queued = pending.splice(0);
      for (const rec of queued) writeSink(rec);
      browserLog("INFO", "main", `pino-roll ready: ${path.join(logDir, `${SERVICE}-`)}`);
    } catch (err) {
      // Do NOT swallow — surface why the file sink failed so it is diagnosable.
      try {
        console.error("[logger] initLogger failed:", (err as Error)?.message ?? err);
      } catch {
        /* ignore */
      }
      fileSinkReady = false;
      fileSinkFailed = true;
      // Drop buffered entries (no file sink to flush to) — prevents unbounded growth.
      pending.length = 0;
    }
  })();
  return initPromise;
}

/** Write a full envelope into the pino file sink (no level gating — caller already gated). */
function writeSink(rec: Envelope): void {
  if (!pinoLogger) return;
  const fn = pinoLogger[rec.level.toLowerCase()];
  if (typeof fn !== "function") return;
  const { message, ...rest } = redactRecord({ ...rec });
  try {
    // pino level methods read envelope state off `this` (msgPrefix/write
    // symbols) — extracting the method and calling it detached leaves `this`
    // undefined and throws, which (because initLogger flushes buffered records
    // inside its own try) marks the sink as failed forever: the L0 file stays
    // empty and every forwarded record is dropped (TODO-004). Keep the logger
    // defect-proof per the contract: a sink failure must never break
    // application logic.
    fn.call(pinoLogger, rest, message);
  } catch (err) {
    try {
      console.error("[logger] writeSink failed:", (err as Error)?.message ?? err);
    } catch {
      /* ignore */
    }
  }
}

/**
 * File-sink health (contract §6.6). Lets the startup self-check assert the L0
 * sink actually came up instead of silently degrading to console-only logging.
 *
 * This is the **initialization snapshot**: the flags are set by `initLogger()`
 * and are not flipped by later runtime stream errors, so it answers "did the
 * sink come up?", not "is it still writable?".
 */
export function getSinkStatus(): { ready: boolean; failed: boolean } {
  return { ready: fileSinkReady, failed: fileSinkFailed };
}

/**
 * Forward an envelope from renderer/preload (via IPC `log:forward`).
 * Main-process handler: validates, re-redacts at the sink, and writes to file.
 */
export function forward(rec: unknown): void {
  if (!rec || typeof rec !== "object") return;
  const r = rec as Envelope;
  const level = LEVEL_RANK[r.level] != null ? r.level : "INFO";
  if (!shouldLog(level)) return;
  const safe: Envelope = {
    timestamp: typeof r.timestamp === "string" ? r.timestamp : new Date().toISOString(),
    level,
    service: typeof r.service === "string" ? r.service : SERVICE,
    trace_id: typeof r.trace_id === "string" ? r.trace_id : "no-trace",
    span_id: typeof r.span_id === "string" ? r.span_id : null,
    device_id: typeof r.device_id === "string" ? r.device_id : "unknown",
    logger: typeof r.logger === "string" ? r.logger : "forwarded",
    message: typeof r.message === "string" ? r.message : "",
    fields: r.fields && typeof r.fields === "object" ? r.fields : {},
  };
  if (fileSinkReady && pinoLogger) writeSink(safe);
  else if (fileSinkFailed) {
    // File sink is broken — drop to console instead of buffering forever.
    // Re-redact (fail closed): forwarded records arrive unredacted, and the
    // console must never see deny-listed literals either.
    try {
      console.error("[logger] (sink failed, dropping forwarded log)", JSON.stringify(redactRecord({ ...safe })));
    } catch {
      /* ignore */
    }
  } else pending.push(safe);
}

/** Bridge for renderer/preload logs → main process file sink. */
export function setForwarder(fn: ((rec: Envelope) => void) | null): void {
  forwarder = fn;
}

/**
 * Runtime level adjustment (§2 / §6.8): updates the module gate AND the pino
 * sink. Callable from the settings panel / env at any time.
 */
export function configureLogLevel(level: string): void {
  const lvl = String(level).toUpperCase();
  if (LEVEL_RANK[lvl] == null) return;
  minLevel = lvl;
  if (pinoLogger) pinoLogger.level = toPinoLevel(lvl);
  const rec = buildRecord("INFO", "logger", `log level set to ${lvl}`, {});
  if (fileSinkReady && pinoLogger) writeSink(rec);
  else if (fileSinkFailed) {
    try {
      console.log(`[logger] log level set to ${lvl} (sink failed)`);
    } catch {
      /* ignore */
    }
  } else pending.push(rec);
}

export function getLogLevel(): string {
  return minLevel;
}

export function log(
  level: "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR" | "FATAL",
  component: string,
  message: string,
  fields: Record<string, unknown> = {},
): void {
  // Renderer/preload (forwarder attached): defer level gating to main's forward(),
  // which re-gates against the main-process configuration. Local gating would
  // otherwise drop DEBUG/TRACE lines before they ever reach the L0 sink.
  if (!forwarder && !shouldLog(level)) return;
  const rec = buildRecord(level, component, message, fields);
  if (fileSinkReady && pinoLogger) {
    writeSink(rec);
    return;
  }
  if (initPromise && !fileSinkFailed) {
    // Node main process, sink still initializing — buffer to avoid loss.
    pending.push(rec);
    return;
  }
  if (fileSinkFailed) {
    // File sink is broken — fall back to the browser sink so logs are not lost.
    browserLog(level, component, message, fields);
    return;
  }
  if (forwarder) {
    // Renderer / preload — bridge to main; keep local ring as diagnostic buffer.
    try {
      forwarder(rec);
    } catch {
      /* forwarder must never break app logic */
    }
    ring.push(JSON.stringify(rec));
    trimRing();
    return;
  }
  browserLog(level, component, message, fields);
}

export const info = (c: string, m: string, f: Record<string, unknown> = {}) => log("INFO", c, m, f);
export const warn = (c: string, m: string, f: Record<string, unknown> = {}) => log("WARN", c, m, f);
export const error = (c: string, m: string, f: Record<string, unknown> = {}) => log("ERROR", c, m, f);
export const debug = (c: string, m: string, f: Record<string, unknown> = {}) => log("DEBUG", c, m, f);
export const detail = (c: string, m: string, f: Record<string, unknown> = {}) => log("TRACE", c, m, f);
export const trace = detail;
export const fatal = (c: string, m: string, f: Record<string, unknown> = {}) => log("FATAL", c, m, f);

/** Error log with full stack + optional error code (contract §6.1). */
export function errorWithStack(component: string, message: string, err: unknown, code?: string): void {
  const e = err instanceof Error ? err : new Error(String(err));
  const fields: Record<string, unknown> = { stack: e.stack ?? e.message };
  if (code) fields.error_code = code;
  log("ERROR", component, message, fields);
}

/**
 * Structured checkpoint log (contract §5 / §10.2).
 * enter/exit → TRACE (detail) level; error → ERROR level.
 */
export interface CheckpointOpts {
  step: string;
  action: "enter" | "exit" | "error";
  result?: "success" | "failed" | "skipped";
  durationMs?: number;
  context?: Record<string, unknown>;
}
export function checkpoint(component: string, opts: CheckpointOpts): void {
  const fields: Record<string, unknown> = { step: opts.step, action: opts.action };
  if (opts.result) fields.result = opts.result;
  if (opts.durationMs != null) fields.duration_ms = opts.durationMs;
  if (opts.context) fields.context = opts.context;
  const level = opts.action === "error" ? "ERROR" : "TRACE";
  log(level, component, `[checkpoint] ${opts.action} ${opts.step}`, fields);
}

// ── Scenario helpers (contract §10) ────────────────────────────────────────
export function scenarioStart(scenarioId: string, opts?: { scenarioName?: string; runId?: string }): void {
  scenarioCtx = {
    scenarioId,
    scenarioName: opts?.scenarioName,
    runId: opts?.runId ?? cryptoRandomTrace(),
    stepId: null,
  };
  checkpoint("scenario", {
    step: "scenario.setup",
    action: "enter",
    result: "success",
    context: { scenario_id: scenarioId, run_id: scenarioCtx.runId, source: "app" },
  });
}

export function scenarioStep(component: string, step: string, context?: Record<string, unknown>): void {
  if (!scenarioCtx) return;
  scenarioCtx.stepId = step;
  checkpoint(component, { step, action: "enter", context });
}

export function scenarioStepEnd(
  component: string,
  step: string,
  result: "success" | "failed" | "skipped" = "success",
  durationMs?: number,
): void {
  if (!scenarioCtx) return;
  scenarioCtx.stepId = step;
  checkpoint(component, { step, action: "exit", result, durationMs });
}

export function scenarioError(component: string, step: string, err: unknown, code?: string): void {
  if (!scenarioCtx) return;
  errorWithStack(component, `[scenario] step failed: ${step}`, err, code);
  checkpoint(component, {
    step,
    action: "error",
    result: "failed",
    context: { scenario_id: scenarioCtx.scenarioId, run_id: scenarioCtx.runId },
  });
}

/** One-line scenario summary (contract §10.5) — single source for aggregation. */
export function scenarioEnd(
  component: string,
  summary?: {
    totalSteps?: number;
    passed?: number;
    failed?: number;
    durationMs?: number;
    failedSteps?: string[];
  },
): void {
  if (!scenarioCtx) return;
  log("INFO", component, "[scenario.result] " + scenarioCtx.scenarioId, {
    scenario_id: scenarioCtx.scenarioId,
    run_id: scenarioCtx.runId,
    ...(summary ?? {}),
  });
  scenarioCtx = null;
}

export function exportRing(): string[] {
  return [...ring];
}

/**
 * Collapse a list of console.log-style arguments into a single string,
 * mirroring how `console.log(a, b, c)` would render them (space-joined,
 * objects JSON-stringified).
 */
function fmt(...args: unknown[]): string {
  return args
    .map((a) => {
      if (typeof a === "string") return a;
      if (a instanceof Error) return a.stack || a.message;
      try {
        return JSON.stringify(a);
      } catch {
        return String(a);
      }
    })
    .join(" ");
}

/**
 * Variadic helpers mirroring `console.log/warn/error/debug`.
 * Accepts any number of arguments (like console) and joins them into a
 * single message string. Use these to migrate `console.*` calls:
 *   console.log(a, b)  ->  L.clog("component", a, b)
 */
export function clog(component: string, ...args: unknown[]): void {
  info(component, fmt(...args));
}
export function clogWarn(component: string, ...args: unknown[]): void {
  warn(component, fmt(...args));
}
export function clogError(component: string, ...args: unknown[]): void {
  error(component, fmt(...args));
}
export function clogDebug(component: string, ...args: unknown[]): void {
  debug(component, fmt(...args));
}
