/**
 * CLI output contract.
 *
 * stdout: payload only — human table lines, or exactly one JSON envelope.
 * stderr: diagnostics, errors, redirected console.log (see guard.ts).
 *
 * Exit codes: 0 ok · 1 runtime error · 2 usage error.
 */
export interface CliIo {
  out(text: string): void
  err(text: string): void
}

export const stdIo: CliIo = {
  out: (text) => void process.stdout.write(text + '\n'),
  err: (text) => void process.stderr.write(text + '\n')
}

export interface JsonEnvelope {
  ok: boolean
  command: string
  data?: unknown
  error?: { code: string; message: string }
}

export type CliErrorCode = 'USAGE' | 'DB' | 'IO' | 'AUTH' | 'SCRAPE' | 'INTERNAL' | 'LICENSE_GATE'

export class CliError extends Error {
  readonly code: CliErrorCode

  constructor(code: CliErrorCode, message: string) {
    super(message)
    this.name = 'CliError'
    this.code = code
  }
}

export function isUsageError(err: unknown): boolean {
  return err instanceof CliError && err.code === 'USAGE'
}

/**
 * Emit a command result in the selected format.
 * `failure` marks a partial/complete failure: ok=false + error are set while
 * `data` (what did run) is still emitted, so automation can inspect both.
 */
export function emitResult(
  io: CliIo,
  json: boolean,
  command: string,
  data: unknown,
  human: () => string,
  failure?: { code: CliErrorCode; message: string }
): void {
  if (json) {
    const envelope: JsonEnvelope = {
      ok: !failure,
      command,
      data,
      ...(failure ? { error: { code: failure.code, message: failure.message } } : {})
    }
    io.out(JSON.stringify(envelope, null, 2))
  } else {
    const text = human()
    if (text.length > 0) io.out(text)
    if (failure) io.err(`error [${failure.code}]: ${failure.message}`)
  }
}

/** Emit a failure envelope / message; returns the process exit code. */
export function emitError(io: CliIo, json: boolean, command: string, err: unknown): number {
  const code: CliErrorCode = err instanceof CliError ? err.code : 'INTERNAL'
  const message = err instanceof Error ? err.message : String(err)
  if (json) {
    const envelope: JsonEnvelope = { ok: false, command, error: { code, message } }
    io.out(JSON.stringify(envelope, null, 2))
  } else {
    io.err(`error [${code}]: ${message}`)
  }
  return code === 'USAGE' ? 2 : 1
}
