/**
 * zhixia.ts — ZhiXia CLI subprocess contract for DouXia.
 *
 * DouXia never talks to AI providers over raw HTTP itself; every AI capability
 * runs through the `zhixia` CLI (one binary, per-agent adapters). The contracts
 * implemented here follow `ZhiXia/docs/engineering/sdk/app_integration_guide.md`:
 *
 *  - Binary is resolved BY NAME on $PATH (or a strict `DOUXIA_ZHIXIA_CLI`
 *    override that never silently falls back to PATH), re-resolved per run.
 *    On Windows, authoritative User/Machine registry PATH entries supplement
 *    a stale inherited process PATH without hardcoding any install path.
 *  - Prompts are delivered via stdin only (never argv) and capped at 10 MiB
 *    BEFORE any spawn (fatal, no partial child work).
 *  - Credentials are staged into KylinKeystore via `--secret-set <agent>` with
 *    the value on stdin — never in argv, never in logs, never in DouXia config.
 *    The built-in agent uses DouXia's own CLI profile so staging, probes and
 *    runs share one slot independently of the CLI's default profile.
 *  - An unsaved draft key is the documented test-only exception: injected as a
 *    child-process env var (`ZHIXIA_API_KEY`), never persisted, logged only as
 *    a `hasDraftKey` boolean.
 *  - The child environment filters every ambient `ZHIXIA_*` variable
 *    (case-insensitive) so stale `ZHIXIA_BASE_URL` cannot conflict with
 *    explicit flags, and drops `ELECTRON_RUN_AS_NODE` (editor-host leak).
 *  - Discovery (`--list-tools` / `--list-models`) failures return an explicit
 *    unavailable/unknown result — never a cached "empty" list.
 *  - Connection tests are a REAL one-turn agent probe; `--check-auth` alone is
 *    never treated as the connection verdict.
 *  - Exit codes map to explicit error classes; only timeout (124) is
 *    automatically retryable, and missing-binary/config failures are fatal.
 */

import { execFileSync, spawn } from 'child_process'
import { accessSync, constants, mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { debug as L_debug, error as L_error, info as L_info, warn as L_warn } from '../shared/logger'

/** Aligned with ZhiXia `core.MaxPromptBytes` — enforced before any spawn. */
export const MAX_PROMPT_BYTES = 10 << 20

/**
 * DouXia-owned built-in CLI profile. The CLI derives the keystore entry from
 * this name (`zhixia.zhixia.douxia`), so staging, probes and task runs all use
 * the same slot regardless of the CLI file's default profile. DouXia never
 * sets this as the default and never removes it.
 */
export const DOUXIA_ZHIXIA_PROFILE = 'douxia'
const BUILTIN_ZHIXIA_AGENT = 'zhixia'
/** Neutral endpoint for `profile add`; the real endpoint is passed per run. */
const DOUXIA_PROFILE_PLACEHOLDER_BASE_URL = 'https://example.com'

/**
 * Fixed outer grace on top of the inner `--timeout` (D-6): the inner timeout is
 * authoritative; the outer deadline only guards a hung child. Deliberately NOT
 * configurable per call.
 */
const OUTER_TIMEOUT_GRACE_SECS = 10

/** Cold-start budget for discovery commands (CeXia uses the same 40 s). */
const DISCOVERY_TIMEOUT_SECS = 40

/** Real-turn connection probe: temp workdir, 30 s, 1 turn, 0 tools. */
const PROBE_TIMEOUT_SECS = 30
const STDERR_TAIL_CAP = 800
const STDOUT_CAP = 2 << 20

/** Test/deployment override. Semantics are explicit and strict: an invalid
 * override is treated as "binary not found" — never a silent PATH fallback. */
const OVERRIDE_ENV = 'DOUXIA_ZHIXIA_CLI'

export type ZhixiaErrorKind =
  | 'missing_binary'
  | 'prompt_too_large'
  | 'timeout'
  | 'budget'
  | 'tool_denied'
  | 'config'
  | 'internal'

export class ZhixiaError extends Error {
  readonly kind: ZhixiaErrorKind
  readonly retryable: boolean

  constructor(kind: ZhixiaErrorKind, message: string, retryable = false) {
    super(message)
    this.name = 'ZhixiaError'
    this.kind = kind
    this.retryable = retryable
  }
}

type ZhixiaResolveSource =
  | 'override'
  | 'process-env'
  | 'registry-user'
  | 'registry-machine'
  | 'none'

interface ZhixiaPathSource {
  source: ZhixiaResolveSource
  dirs: string[]
}

const WINDOWS_USER_ENV_KEY = 'HKCU\\Environment'
const WINDOWS_MACHINE_ENV_KEY = 'HKLM\\SYSTEM\\CurrentControlSet\\Control\\Session Manager\\Environment'
const WINDOWS_REGISTRY_TIMEOUT_MS = 5000

function missingBinaryMessage(): string {
  const base =
    '未找到 zhixia 命令行工具。请安装 ZhiXia 并确保 `zhixia --version` 在 PATH 中可用，' +
    `或设置环境变量 ${OVERRIDE_ENV} 指向可执行的 zhixia 文件。`
  return process.platform === 'win32'
    ? base +
      ' Windows 下若已安装但仍找不到，可能是当前进程继承了安装前的旧 PATH；' +
      '请注销并重新登录后重新启动豆匣，' +
      `或将 ${OVERRIDE_ENV} 指向已安装的 zhixia.exe。`
    : base
}

/** Expand `%VAR%` references from the OS environment (case-insensitive on Windows). Unknown tokens stay verbatim. */
export function expandWindowsPathVars(value: string, env: NodeJS.ProcessEnv = process.env): string {
  const byLower = new Map<string, string>()
  for (const [k, v] of Object.entries(env)) {
    if (v !== undefined) byLower.set(k.toLowerCase(), v)
  }
  return value.replace(/%([^%]+)%/g, (token, name: string) => byLower.get(name.toLowerCase()) ?? token)
}

/** System32 `reg.exe` — never resolve a bare name that could be hijacked via cwd/PATH (§1.8). */
export function windowsRegExe(): string {
  const root = process.env.SystemRoot || process.env.windir
  if (!root) return ''
  const candidate = join(root, 'System32', 'reg.exe')
  try {
    accessSync(candidate, constants.X_OK)
    return candidate
  } catch {
    return ''
  }
}

/** Read-only Windows registry PATH query; returns '' on any non-Windows host or failure. */
export function readWindowsRegistryPath(key: string): string {
  if (process.platform !== 'win32') return ''
  const reg = windowsRegExe()
  if (!reg) return ''
  try {
    const output = execFileSync(reg, ['query', key, '/v', 'PATH'], {
      encoding: 'utf8',
      windowsHide: true,
      timeout: WINDOWS_REGISTRY_TIMEOUT_MS,
      stdio: ['ignore', 'pipe', 'pipe']
    })
    const line = String(output).split(/\r?\n/).find((l) => /^\s*PATH\s+REG_(?:EXPAND_)?SZ\s+/i.test(l))
    if (!line) return ''
    return line.replace(/^\s*PATH\s+REG_(?:EXPAND_)?SZ\s+/i, '').trim()
  } catch {
    return ''
  }
}

function normalizeWindowsPathDir(dir: string): string {
  return dir.trim().replace(/^"|"$/g, '').replace(/[\\/]+$/, '').toLowerCase()
}

/** Windows-only registry PATH sources (User, then Machine), excluding process PATH entries. */
function windowsRegistrySources(): ZhixiaPathSource[] {
  const seen = new Set((process.env.PATH || '').split(';')
    .filter(Boolean).map(normalizeWindowsPathDir))
  const sources: ZhixiaPathSource[] = []
  for (const [source, key] of [
    ['registry-user', WINDOWS_USER_ENV_KEY],
    ['registry-machine', WINDOWS_MACHINE_ENV_KEY]
  ] as const) {
    const raw = readWindowsRegistryPath(key)
    if (!raw) continue
    const dirs = expandWindowsPathVars(raw)
      .split(';')
      .map((d) => d.trim().replace(/^"|"$/g, ''))
      .filter((d) => {
        if (!d) return false
        const norm = normalizeWindowsPathDir(d)
        if (seen.has(norm)) return false
        seen.add(norm)
        return true
      })
    sources.push({ source, dirs })
  }
  return sources
}

/** Bounded resolve diagnostic — source, candidate count and resolved path only, never PATH/env contents. */
function logResolve(source: ZhixiaResolveSource, candidates: number, path?: string): void {
  L_info('zhixia', '[zhixia] resolve', {
    source,
    candidates,
    found: !!path,
    path: path ?? ''
  })
}

/**
 * Resolve the zhixia binary. Re-resolved on every run (never cached), so a
 * freshly installed binary works without restarting DouXia.
 */
export function resolveZhixiaBinary(): string {
  const override = process.env[OVERRIDE_ENV]
  if (override && override.trim() !== '') {
    // Strict override: invalid value → not found (config errors must not be
    // masked by whatever happens to sit on PATH or in the registry).
    try {
      accessSync(override, constants.X_OK)
      logResolve('override', 1, override)
      return override
    } catch {
      logResolve('none', 1)
      throw new ZhixiaError('missing_binary', missingBinaryMessage())
    }
  }
  const win32 = process.platform === 'win32'
  const exts = win32 ? ['.exe', '.cmd', '.bat', ''] : ['']
  let candidates = 0
  const scan = (source: ZhixiaResolveSource, dirs: string[]): string | undefined => {
    for (const dir of dirs) {
      if (!dir) continue
      for (const ext of exts) {
        const candidate = join(dir, `zhixia${ext}`)
        candidates++
        try {
          accessSync(candidate, constants.X_OK)
          logResolve(source, candidates, candidate)
          return candidate
        } catch {
          // keep scanning
        }
      }
    }
    return undefined
  }

  const processDirs = (process.env.PATH || '').split(win32 ? ';' : ':')
  const onPath = scan('process-env', processDirs)
  if (onPath) return onPath

  // TODO-046: consult authoritative registry PATH only when name-on-PATH fails.
  if (win32) {
    for (const { source, dirs } of windowsRegistrySources()) {
      const fromRegistry = scan(source, dirs)
      if (fromRegistry) return fromRegistry
    }
  }
  logResolve('none', candidates)
  throw new ZhixiaError('missing_binary', missingBinaryMessage())
}

/**
 * Child environment: inherit the parent env minus every ambient `ZHIXIA_*`
 * variable (case-insensitive — Windows env names are case-insensitive) and
 * minus `ELECTRON_RUN_AS_NODE`. `KYLINKEYSTORE_LIB` / `KYLINKEYSTORE_DIR` are
 * ZhiXia's documented native-library resolution entry points, not secrets, and
 * pass through untouched. A draft key is injected only here (test-only
 * exception) — never persisted, never logged.
 */
export function zhixiaChildEnv(draftKey?: string): NodeJS.ProcessEnv {
  const env: NodeJS.ProcessEnv = {}
  for (const [k, v] of Object.entries(process.env)) {
    if (v === undefined) continue
    if (/^zhixia_/i.test(k)) continue
    if (k === 'ELECTRON_RUN_AS_NODE') continue
    env[k] = v
  }
  if (draftKey) env.ZHIXIA_API_KEY = draftKey
  return env
}

/** Guard applied before ANY spawn (including `--secret-set`): an over-limit
 * prompt must fail closed before a child can repeatedly trip on it. */
export function assertPromptSize(prompt: string, what = 'prompt'): void {
  const bytes = Buffer.byteLength(prompt, 'utf8')
  if (bytes > MAX_PROMPT_BYTES) {
    throw new ZhixiaError(
      'prompt_too_large',
      `${what} 超过 ${MAX_PROMPT_BYTES >> 20} MiB 上限（${bytes} 字节）。请缩短内容后重试。`
    )
  }
}

interface RunResult {
  code: number
  stdout: string
  stderrTail: string
}

interface RunOptions {
  /** Payload written to the child's stdin (prompt or secret value). */
  input?: string
  /** Seconds budget for the child; an outer grace is added on top (D-6). */
  timeoutSecs?: number
  /** Stable label for trace logs — never includes input payloads. */
  purpose: string
  /** Draft key injected as the child's ZHIXIA_API_KEY (test-only exception). */
  draftKey?: string
}

/** Low-level spawn wrapper: pipes stdin, drains stdout/stderr with caps,
 * enforces the outer deadline (TERM → KILL → wait), returns exit code. */
function runZhixia(args: string[], opts: RunOptions): Promise<RunResult> {
  const bin = resolveZhixiaBinary()
  const timeoutSecs = opts.timeoutSecs ?? DISCOVERY_TIMEOUT_SECS
  return new Promise((resolve, reject) => {
    const started = Date.now()
    L_info('zhixia', `[zhixia] spawn: ${opts.purpose}`, { argvLen: args.length, timeoutSecs })
    const child = spawn(bin, args, {
      env: zhixiaChildEnv(opts.draftKey),
      windowsHide: true,
      stdio: ['pipe', 'pipe', 'pipe']
    })

    let stdout = ''
    let stderr = ''
    let settled = false
    let stdoutTruncated = false
    let stderrTruncated = false

    child.stdout!.on('data', (chunk: Buffer) => {
      if (stdout.length < STDOUT_CAP) stdout += chunk.toString('utf8')
      else stdoutTruncated = true
    })
    child.stderr!.on('data', (chunk: Buffer) => {
      // Keep only a bounded tail — full stderr never reaches the UI.
      stderr += chunk.toString('utf8')
      if (stderr.length > STDERR_TAIL_CAP * 4) {
        stderr = stderr.slice(-STDERR_TAIL_CAP * 2)
        stderrTruncated = true
      }
    })

    // stdin payloads (prompt / secret) go through the pipe, never argv.
    child.stdin!.on('error', () => {
      /* EPIPE if the child exits early — the exit code is the verdict */
    })
    if (opts.input !== undefined) child.stdin!.write(opts.input)
    child.stdin!.end()

    const outerDeadlineMs = (timeoutSecs + OUTER_TIMEOUT_GRACE_SECS) * 1000
    const timer = setTimeout(() => {
      L_warn('zhixia', `[zhixia] outer deadline hit, killing child: ${opts.purpose}`, {
        timeoutSecs,
        graceSecs: OUTER_TIMEOUT_GRACE_SECS
      })
      child.kill('SIGTERM')
      setTimeout(() => {
        try {
          child.kill('SIGKILL')
        } catch {
          /* already gone */
        }
      }, 2000)
    }, outerDeadlineMs)

    const finish = (fn: () => void) => {
      if (settled) return
      settled = true
      clearTimeout(timer)
      fn()
    }

    child.on('error', (err: NodeJS.ErrnoException) => {
      finish(() => {
        if (err.code === 'ENOENT') {
          reject(new ZhixiaError('missing_binary', missingBinaryMessage()))
        } else {
          reject(new ZhixiaError('internal', `zhixia 子进程启动失败: ${err.message}`))
        }
      })
    })

    child.on('close', (code) => {
      finish(() => {
        const durationMs = Date.now() - started
        const stderrTail = stderr.slice(-STDERR_TAIL_CAP)
        L_info('zhixia', `[zhixia] exit: ${opts.purpose}`, {
          code,
          durationMs,
          stdoutBytes: stdout.length,
          stdoutTruncated,
          stderrTruncated,
          hasStderr: stderr.length > 0
        })
        // Timeout semantics: the child's own 124 is authoritative; an outer
        // kill also maps to timeout so the verdict is never inconsistent (D-6).
        if (code === 124 || code === null) {
          resolve({ code: 124, stdout, stderrTail })
          return
        }
        resolve({ code: code ?? 1, stdout, stderrTail })
      })
    })
  })
}

// ─── Discovery ───────────────────────────────────────────────────────────────

export interface DiscoveredAgent {
  tool: string
  available: boolean
  compatible: boolean
  version: string
  reason: string
}

export type DiscoveryResult =
  | { ok: true; agents: DiscoveredAgent[] }
  | { ok: false; reason: string }

/** `zhixia --list-tools`. A failure is returned explicitly (ok:false with a
 * reason) — NEVER as a successful empty list, and nothing is cached. */
export async function listZhixiaAgents(): Promise<DiscoveryResult> {
  try {
    const { code, stdout, stderrTail } = await runZhixia(['--list-tools'], {
      timeoutSecs: DISCOVERY_TIMEOUT_SECS,
      purpose: 'list-tools'
    })
    // Tolerate log noise: JSON may be preceded by log lines — scan from the
    // first '[' to the last ']' before parsing.
    const start = stdout.indexOf('[')
    const end = stdout.lastIndexOf(']')
    if (start < 0 || end <= start) {
      const reason = `--list-tools 输出无法解析 (exit ${code})${stderrTail ? `: ${stderrTail.slice(0, 200)}` : ''}`
      L_warn('zhixia', `[zhixia] list-tools unparseable`, { code })
      return { ok: false, reason }
    }
    let parsed: unknown
    try {
      parsed = JSON.parse(stdout.slice(start, end + 1))
    } catch (e: any) {
      return { ok: false, reason: `--list-tools 输出不是有效 JSON: ${e?.message ?? e}` }
    }
    if (!Array.isArray(parsed)) return { ok: false, reason: '--list-tools 输出不是数组' }
    const agents: DiscoveredAgent[] = []
    for (const item of parsed) {
      if (!item || typeof item !== 'object' || typeof (item as any).tool !== 'string') continue
      const a = item as Record<string, unknown>
      agents.push({
        tool: a.tool as string,
        available: a.available === true,
        compatible: a.compatible !== false,
        version: typeof a.version === 'string' ? a.version : '',
        reason: typeof a.reason === 'string' ? a.reason : ''
      })
    }
    return { ok: true, agents }
  } catch (err: any) {
    // Missing binary and other fatal spawn errors surface as explicit failure.
    L_error('zhixia', `[zhixia] list-tools failed: ${err?.message ?? err}`)
    return { ok: false, reason: err?.message ?? String(err) }
  }
}

export type ModelsResult = { ok: true; models: string[] } | { ok: false; reason: string }

/** `zhixia --list-models <tool>`. A note ("provide the model id explicitly") or
 * an error ("enumeration timed out") is UNKNOWN — returned as ok:false with the
 * reason, never as a successful empty model list. */
export async function listZhixiaModels(agent: string): Promise<ModelsResult> {
  try {
    const { code, stdout, stderrTail } = await runZhixia(['--list-models', agent], {
      timeoutSecs: DISCOVERY_TIMEOUT_SECS,
      purpose: 'list-models'
    })
    const start = stdout.indexOf('{')
    const end = stdout.lastIndexOf('}')
    if (start < 0 || end <= start) {
      return { ok: false, reason: `--list-models 输出无法解析 (exit ${code})${stderrTail ? `: ${stderrTail.slice(0, 200)}` : ''}` }
    }
    let parsed: Record<string, unknown>
    try {
      parsed = JSON.parse(stdout.slice(start, end + 1))
    } catch (e: any) {
      return { ok: false, reason: `--list-models 输出不是有效 JSON: ${e?.message ?? e}` }
    }
    if (typeof parsed.error === 'string' && parsed.error) {
      return { ok: false, reason: parsed.error }
    }
    if (typeof parsed.note === 'string' && parsed.note) {
      return { ok: false, reason: parsed.note }
    }
    if (Array.isArray(parsed.models)) {
      const models = parsed.models.filter((m): m is string => typeof m === 'string')
      return { ok: true, models }
    }
    return { ok: false, reason: '--list-models 返回中没有模型列表' }
  } catch (err: any) {
    L_error('zhixia', `[zhixia] list-models failed: ${err?.message ?? err}`)
    return { ok: false, reason: err?.message ?? String(err) }
  }
}

// ─── Secrets ─────────────────────────────────────────────────────────────────

/**
 * Stage a credential into KylinKeystore via `zhixia --secret-set <agent>`;
 * the value travels through stdin and NEVER appears in argv or logs.
 * Throws ZhixiaError('config') on failure — callers must treat this as fatal
 * (a wrong/failed staging would attribute usage to the wrong credentials).
 */
export async function stageZhixiaSecret(agent: string, key: string): Promise<void> {
  const args = ['--secret-set', agent]
  if (agent === BUILTIN_ZHIXIA_AGENT) args.push('--profile', DOUXIA_ZHIXIA_PROFILE)
  L_info('zhixia', `[zhixia] staging secret for agent`, {
    agent,
    profile: agent === BUILTIN_ZHIXIA_AGENT ? DOUXIA_ZHIXIA_PROFILE : '',
    hasKey: true
  })
  const { code, stderrTail } = await runZhixia(args, {
    input: key,
    timeoutSecs: 30,
    purpose: 'secret-set'
  })
  if (code !== 0) {
    L_error('zhixia', `[zhixia] secret-set failed`, { agent, code })
    throw new ZhixiaError(
      'config',
      `写入 KylinKeystore 失败 (exit ${code})${stderrTail ? `: ${stderrTail.slice(0, 200)}` : ''}`
    )
  }
}

// ─── stream-json event parsing ───────────────────────────────────────────────

export const SUPPORTED_SCHEMA_VERSION = 1

/** ZhiXia emits `COMPLETED`; `ok` is kept only for older host stand-ins. */
const SUCCESS_RESULT_STATUSES = new Set(['COMPLETED', 'ok'])

export interface StreamEvents {
  assistantText: string
  resultStatus: string | null
  errorCode: string | null
  errorSummary: string | null
  /** Terminal `error` event seen after a `result` (failed run marker). */
  terminalError: boolean
}

/**
 * Parse the NDJSON stream-json event stream. Non-JSON lines are skipped
 * (blank lines / chatter are not fatal). Unknown event types are skipped.
 * A `schema_version` newer than the host's supported version fails closed.
 */
export function parseStreamEvents(stdout: string): StreamEvents {
  const events: StreamEvents = {
    assistantText: '',
    resultStatus: null,
    errorCode: null,
    errorSummary: null,
    terminalError: false
  }
  for (const line of stdout.split('\n')) {
    const trimmed = line.trim()
    if (!trimmed || !trimmed.startsWith('{')) continue
    let ev: Record<string, unknown>
    try {
      ev = JSON.parse(trimmed)
    } catch {
      continue // non-JSON line — skip, not fatal
    }
    if (typeof ev.type !== 'string') continue
    const schema = ev.schema_version
    if (typeof schema === 'number' && schema > SUPPORTED_SCHEMA_VERSION) {
      throw new ZhixiaError(
        'config',
        `ZhiXia 事件 schema 版本过新 (${schema} > ${SUPPORTED_SCHEMA_VERSION})，请升级豆匣或降级 ZhiXia。`
      )
    }
    switch (ev.type) {
      case 'assistant_delta':
        if (typeof ev.text === 'string') events.assistantText += ev.text
        break
      case 'result':
        events.resultStatus = typeof ev.status === 'string' ? ev.status : null
        break
      case 'error':
        // Failed runs append a terminal error AFTER result — never assume
        // "last event = result" or use "last event" to judge success.
        events.errorCode = typeof ev.error_code === 'string' ? ev.error_code : null
        events.errorSummary = typeof ev.summary === 'string' ? ev.summary : null
        events.terminalError = true
        break
      default:
        // tool_call / tool_result / run_start / unknown types: progress only.
        // DouXia is a host, not a second agent runtime — it never executes
        // agent tools itself.
        break
    }
  }
  return events
}

// ─── Real-turn connection probe ──────────────────────────────────────────────

export interface ProbeProfile {
  agent: string
  useByok: boolean
  provider?: string
  baseUrl?: string
  model?: string
}

/** Provider used both for the explicit run flag and for profile preparation —
 * the CLI forbids changing a profile's provider at run time. */
function zhixiaProvider(profile: ProbeProfile): string {
  const provider = profile.provider?.trim()
  return provider ? provider : 'openai-compatible'
}

/** The profile URL is only a placeholder, never a usable endpoint. */
function hasBuiltinEndpoint(profile: ProbeProfile): boolean {
  return profile.agent !== BUILTIN_ZHIXIA_AGENT || !!(profile.useByok && profile.baseUrl && profile.baseUrl.trim() !== '')
}

/** Serialize profile-add calls without caching readiness — an out-of-band
 * profile change must be repaired on the next run, not after a restart. */
let douxiaProfileReady: Promise<void> = Promise.resolve()

async function addDouxiaZhixiaProfile(provider: string): Promise<void> {
  const args = [
    'profile', 'add',
    '--name', DOUXIA_ZHIXIA_PROFILE,
    '--provider', provider,
    '--base-url', DOUXIA_PROFILE_PLACEHOLDER_BASE_URL
  ]
  L_debug('zhixia', '[zhixia] preparing DouXia CLI profile', { profile: DOUXIA_ZHIXIA_PROFILE, provider })
  const { code, stderrTail } = await runZhixia(args, {
    timeoutSecs: DISCOVERY_TIMEOUT_SECS,
    purpose: 'profile-add'
  })
  if (code !== 0) {
    L_error('zhixia', '[zhixia] profile-add failed', { profile: DOUXIA_ZHIXIA_PROFILE, provider, code })
    throw new ZhixiaError(
      'config',
      `准备 DouXia 专用 ZhiXia profile 失败 (exit ${code})${stderrTail ? `: ${stderrTail.slice(0, 200)}` : ''}`
    )
  }
}

/**
 * Ensure DouXia's own CLI profile exists with the provider this run needs.
 * This only upserts one named entry; it never touches the CLI default or
 * another app's profile. The endpoint here is a neutral placeholder — the
 * user's real endpoint is passed explicitly per run, and no credential ever
 * enters this command.
 */
function ensureDouxiaZhixiaProfile(provider: string): Promise<void> {
  douxiaProfileReady = douxiaProfileReady.catch(() => undefined).then(() => addDouxiaZhixiaProfile(provider))
  douxiaProfileReady.catch(() => undefined) // consume the rejection; the caller still gets it
  return douxiaProfileReady
}

/** Strip `user:pass@` from a URL before it enters argv (URLs are not secrets,
 * but userinfo must never leak into process lists). */
export function scrubUserinfo(url: string): string {
  try {
    const u = new URL(url)
    if (u.username || u.password) {
      u.username = ''
      u.password = ''
      return u.toString()
    }
    return url
  } catch {
    return url.replace(/[a-zA-Z][a-zA-Z0-9+.-]*:\/\/[^/@]+@/, '$1@')
  }
}

/**
 * Build agent argv per the documented contract: external model source (BYOK)
 * with a URL → `--model-source external --base-url <url>`; no URL → omit both
 * flags (a bare `--model-source external` without a URL fails closed for
 * runnable setups). Model passed through when set. Built-in agent gets
 * stream-json output plus an explicit 1-turn / 0-tool budget.
 */
function buildAgentArgs(profile: ProbeProfile, workDir: string, timeoutSecs: number): string[] {
  const args: string[] = ['--tool', profile.agent, '--prompt-stdin', '--work-dir', workDir, '--timeout', String(timeoutSecs)]
  const byokUrl = profile.useByok && profile.baseUrl && profile.baseUrl.trim() !== ''
  if (byokUrl) {
    args.push('--model-source', 'external', '--base-url', scrubUserinfo(profile.baseUrl!.trim()))
  }
  if (profile.model && profile.model.trim() !== '') args.push('--model', profile.model.trim())
  if (profile.agent === BUILTIN_ZHIXIA_AGENT) {
    args.push('--profile', DOUXIA_ZHIXIA_PROFILE)
    args.push('--provider', zhixiaProvider(profile), '--max-turns', '1', '--max-tool-calls', '0', '--output-format', 'stream-json')
  }
  return args
}

/**
 * REAL one-turn agent probe (TODO-067 contract): temp workdir, 30 s, 1 turn,
 * 0 tools, prompt via stdin. `--check-auth` alone is NEVER the verdict.
 * The renderer receives only `{ success, message }` with fixed copy — all
 * diagnostics stay in the structured log.
 */
export async function probeConnection(profile: ProbeProfile, draftKey?: string): Promise<{ success: boolean; message: string }> {
  if (!hasBuiltinEndpoint(profile)) {
    L_warn('zhixia', '[zhixia] connection probe skipped: missing base URL', { agent: profile.agent })
    return { success: false, message: '连接失败: 请检查模型 / provider / Base URL / API Key 配置' }
  }
  if (profile.agent === BUILTIN_ZHIXIA_AGENT) await ensureDouxiaZhixiaProfile(zhixiaProvider(profile))
  const workDir = mkdtempSync(join(tmpdir(), 'douxia-zhixia-probe-'))
  const args = buildAgentArgs(profile, workDir, PROBE_TIMEOUT_SECS)

  L_info('zhixia', '[zhixia] connection probe start', {
    agent: profile.agent,
    useByok: profile.useByok,
    provider: zhixiaProvider(profile),
    hasDraftKey: !!draftKey,
    hasBaseUrl: !!(profile.useByok && profile.baseUrl && profile.baseUrl.trim() !== '')
  })

  try {
    const { code, stdout, stderrTail } = await runZhixia(args, {
      input: 'Hi',
      timeoutSecs: PROBE_TIMEOUT_SECS,
      purpose: 'connection-probe',
      draftKey
    })
    const events = parseStreamEvents(stdout)

    if (code === 0 && !events.terminalError && (!events.resultStatus || SUCCESS_RESULT_STATUSES.has(events.resultStatus))) {
      L_info('zhixia', '[zhixia] connection probe ok', { agent: profile.agent, resultStatus: events.resultStatus ?? '' })
      return { success: true, message: '连接成功' }
    }

    // Failure: fixed user copy; details (errorCode / bounded stderr) to log only.
    L_warn('zhixia', '[zhixia] connection probe failed', {
      agent: profile.agent,
      code,
      resultStatus: events.resultStatus ?? '',
      errorCode: events.errorCode ?? '',
      errorSummary: (events.errorSummary ?? '').slice(0, 200),
      stderrTail: stderrTail.slice(0, 200)
    })
    if (code === 124) {
      return { success: false, message: '连接失败: 测试超时，可稍后重试' }
    }
    if (code === 125) {
      return { success: false, message: '连接失败: Agent 预算耗尽' }
    }
    if (code === 126) {
      return { success: false, message: '连接失败: 工具调用被策略拒绝' }
    }
    return { success: false, message: '连接失败: 请检查模型 / provider / Base URL / API Key 配置' }
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true })
    } catch {
      /* best-effort cleanup */
    }
  }
}

/** One-turn task run used by TODO-044's adapters; exposed here so the runner
 * contract (env filtering, prompt guard, timeout mapping) stays in one place.
 * Returns the final assistant text parsed from the event stream. */
export async function runAgentTurn(
  profile: ProbeProfile,
  prompt: string,
  opts: { timeoutSecs?: number } = {}
): Promise<{ text: string; exitCode: number }> {
  assertPromptSize(prompt)
  if (!hasBuiltinEndpoint(profile)) {
    L_warn('zhixia', '[zhixia] agent turn skipped: missing base URL', { agent: profile.agent })
    throw new ZhixiaError('config', 'AI 任务失败：请检查 Base URL 与凭据配置')
  }
  if (profile.agent === BUILTIN_ZHIXIA_AGENT) await ensureDouxiaZhixiaProfile(zhixiaProvider(profile))
  const workDir = mkdtempSync(join(tmpdir(), 'douxia-zhixia-run-'))
  const args = buildAgentArgs(profile, workDir, opts.timeoutSecs ?? 120)
  L_debug('zhixia', '[zhixia] agent turn start', {
    agent: profile.agent,
    promptBytes: Buffer.byteLength(prompt, 'utf8')
  })
  try {
    const { code, stdout, stderrTail } = await runZhixia(args, {
      input: prompt,
      timeoutSecs: opts.timeoutSecs ?? 120,
      purpose: 'agent-turn'
    })
    const events = parseStreamEvents(stdout)
    if (code !== 0 || events.terminalError) {
      L_warn('zhixia', '[zhixia] agent turn failed', {
        agent: profile.agent,
        code,
        errorCode: events.errorCode ?? '',
        stderrTail: stderrTail.slice(0, 200)
      })
      if (code === 124) throw new ZhixiaError('timeout', 'AI 任务超时', true)
      if (code === 125) throw new ZhixiaError('budget', 'AI 任务预算耗尽（turns / tool calls）')
      if (code === 126) throw new ZhixiaError('tool_denied', '工具调用被策略拒绝')
      throw new ZhixiaError('config', 'AI 任务失败：请检查 Agent 与凭据配置')
    }
    return { text: events.assistantText, exitCode: code }
  } finally {
    try {
      rmSync(workDir, { recursive: true, force: true })
    } catch {
      /* best-effort cleanup */
    }
  }
}
