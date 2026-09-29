/**
 * stdout guard — MUST be the first import of src/cli/main.ts.
 *
 * The CLI contract: in `--json` mode stdout carries exactly one JSON envelope;
 * in human mode it carries exactly the command payload. Any console chatter
 * (logger browser-fallback lines, dependency noise) therefore goes to stderr.
 * `console.log/info/debug` are stdout aliases (warn/error already go to
 * stderr), so redirecting them once, before any module-scope log can run,
 * keeps stdout clean for both modes.
 */

console.log = console.info = console.debug = (...args: unknown[]): void => {
  try {
    process.stderr.write(args.map((a) => (typeof a === 'string' ? a : safeInspect(a))).join(' ') + '\n')
  } catch {
    /* stderr unavailable — drop the line */
  }
}

function safeInspect(v: unknown): string {
  try {
    return typeof v === 'string' ? v : JSON.stringify(v)
  } catch {
    return String(v)
  }
}
