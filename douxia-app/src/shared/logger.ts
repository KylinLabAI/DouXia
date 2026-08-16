/**
 * DouXia unified logger (TypeScript, Electron app).
 *
 * Contract: logger-architect — L0 local rotating JSON envelope.
 *
 * Main process (Node available) writes rotating JSON files via pino + pino-roll.
 * Renderer / preload (browser env) use an in-memory ring + console; the
 * envelope shape is identical across both targets.
 */
const SERVICE = "douxia-app";

const REDACT_KEYS = new Set([
  "password", "token", "authorization", "secret", "cookie",
  "ssn", "id_card", "phone", "email", "api_key",
]);

const RING_SIZE = 500;
const ring: string[] = [];

let traceId = "no-trace";
let deviceId: string | null = null;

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
  // instead of throwing ReferenceError on every log call (which previously
  // killed goToActiveVendor / handleMenuSelect at their first L.clog line).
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
  return deviceId;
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

function cryptoRandomTrace(): string {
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
  let owner = false;
  if (outgoing === "no-trace") {
    outgoing = cryptoRandomTrace();
    setTraceId(outgoing); // explicit bind so this request's logs carry the id
    owner = true;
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

function redact(fields: Record<string, unknown>): Record<string, unknown> {
  const out: Record<string, unknown> = {};
  for (const k of Object.keys(fields)) out[k] = REDACT_KEYS.has(k.toLowerCase()) ? "***" : fields[k];
  return out;
}

function buildRecord(
  level: string,
  component: string,
  message: string,
  fields: Record<string, unknown>,
) {
  return {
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
  if (ring.length > RING_SIZE) ring.shift();
  const fn = level === "ERROR" || level === "FATAL" ? console.error
    : level === "WARN" ? console.warn : console.log;
  try {
    fn(line);
  } catch {
    /* console may be unavailable in exotic environments */
  }
}

// ---- Node / main process target (pino-roll rotating JSON) ------------------
let pinoLog: typeof browserLog | null = null;

try {
  // Only resolved when run inside the Electron main process (Node).
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const pino = require("pino");
  // eslint-disable-next-line @typescript-eslint/no-var-requires
  const path = require("path");
  const fs = require("fs");
  const osMod = require("os");

  const logDir = path.join(osMod.homedir(), ".douxia", "logs");
  fs.mkdirSync(logDir, { recursive: true });
  const device = loadDeviceId();

  // pino-roll v1.x is async — returns Promise<SonicBoom>.
  // We fire-and-forget; early calls fall back to browserLog until ready.
  require("pino-roll")({
    file: path.join(logDir, `${SERVICE}-`),
    freq: "daily",
    size: "10M",
    maxFiles: 20,
    mkdir: true,
  }).then((stream: any) => {
    const logger = pino(
      {
        level: "debug",
        base: { service: SERVICE, device_id: device },
        timestamp: pino.stdTimeFunctions.isoTime,
        formatters: {
          level: (label: string) => ({ level: label.toUpperCase() }),
        },
      },
      stream,
    );
    pinoLog = (level, component, message, fields = {}) => {
      const rec = redact(fields);
      (logger as any)[level.toLowerCase()]({ component, trace_id: traceId, ...rec }, message);
    };
    // Surfacing the switch to the file sink so we can SEE it take effect.
    try {
      browserLog("INFO", "main", `pino-roll ready: ${path.join(logDir, `${SERVICE}-`)}`);
    } catch {
      /* ignore */
    }
  }).catch((err: any) => {
    // Do NOT swallow — surface why the file sink failed so it is diagnosable.
    try {
      console.error("[logger] pino-roll init failed:", err?.message ?? err);
    } catch {
      /* ignore */
    }
  });
} catch {
  // pino / pino-roll not available (renderer / preload) — fall back to ring.
  pinoLog = null;
}

export function log(
  level: "TRACE" | "DEBUG" | "INFO" | "WARN" | "ERROR" | "FATAL",
  component: string,
  message: string,
  fields: Record<string, unknown> = {},
): void {
  // pinoLog is assigned asynchronously (pino-roll v1 returns a Promise), so the sink
  // must be resolved on EVERY call. Binding it once at module load (the old `sink`
  // const) pinned us to browserLog forever — logs never reached disk.
  const activeSink: typeof browserLog = pinoLog ?? browserLog;
  activeSink(level, component, message, fields);
}

export const info = (c: string, m: string, f: Record<string, unknown> = {}) => log("INFO", c, m, f);
export const warn = (c: string, m: string, f: Record<string, unknown> = {}) => log("WARN", c, m, f);
export const error = (c: string, m: string, f: Record<string, unknown> = {}) => log("ERROR", c, m, f);
export const debug = (c: string, m: string, f: Record<string, unknown> = {}) => log("DEBUG", c, m, f);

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
