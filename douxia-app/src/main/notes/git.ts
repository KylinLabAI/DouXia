/**
 * Knowledge-note Git sync (plan §3 / §2 step 6).
 *
 * Optional: only runs when `note_git_auto_push` is on AND `note_repo_url` is
 * set. It never creates a repo (`git init` is a user decision) — a non-repo
 * folder reports GIT_NOT_A_REPO. The commit only ever contains the note files
 * from this run (pathspec-limited), so a user's other staged changes are never
 * swept in; the push targets the configured `note_repo_url` and its failure is
 * reported without rolling the commit back.
 */
import { execFile } from 'child_process'
import { getSetting } from '../database'
import * as L from '../../shared/logger'

export interface GitSyncResult {
  skipped: boolean
  /** Set when skipped (config off) or when there was nothing to commit. */
  reason?: string
  committed: boolean
  pushed: boolean
  commit?: string
  /** GIT_* code, optional human detail after the colon. Never contains secrets. */
  error?: string
}

interface GitRun {
  code: number
  stdout: string
  stderr: string
  /** true when the git binary itself could not be spawned (ENOENT). */
  missing?: boolean
}

function runGit(args: string[], cwd: string): Promise<GitRun> {
  return new Promise((resolve) => {
    execFile(
      'git',
      args,
      {
        cwd,
        encoding: 'utf-8',
        maxBuffer: 1024 * 1024,
        timeout: 60000,
        windowsHide: true,
        // Never prompt for credentials from a headless GUI process: a prompt
        // would hang the window. GIT_ASKPASS=echo makes git fail fast instead.
        env: { ...process.env, GIT_TERMINAL_PROMPT: '0', GIT_ASKPASS: 'echo' }
      },
      (err, stdout, stderr) => {
        if ((err as any)?.code === 'ENOENT') {
          resolve({ code: 127, stdout: '', stderr: 'git executable not found', missing: true })
          return
        }
        const code = typeof (err as any)?.code === 'number' ? (err as any).code : err ? 1 : 0
        resolve({ code, stdout: stdout || '', stderr: stderr || '' })
      }
    )
  })
}

function detail(r: GitRun, repoUrl?: string | null): string {
  // Collapse whitespace first so a URL wrapped across lines matches again, then
  // redact, then truncate — credentials must never reach the log/error string:
  // the userinfo part of ANY url is masked (the upstream url may differ from
  // note_repo_url), plus the configured url verbatim as a belt-and-braces pass.
  let text = (r.stderr || r.stdout).trim().replace(/\s+/g, ' ')
  text = text.replace(/\b([a-z][a-z0-9+.-]*:\/\/)[^/\s@]+@/gi, '$1***@')
  if (repoUrl) text = text.split(repoUrl).join('<repo>')
  return text.slice(0, 300)
}

function commitMessage(raw: string): string {
  const oneLine = (raw || '').replace(/\s+/g, ' ').trim().slice(0, 100)
  return `docs(notes): ${oneLine || 'knowledge note'}`
}

/** add → commit → push for the files a generation run just wrote. */
export async function syncNoteRepo(opts: {
  dir: string
  files: string[]
  message: string
  /** Per-run override of the `note_git_auto_push` setting (dialog switch, plan §12.2). */
  autoPush?: boolean
}): Promise<GitSyncResult> {
  const t0 = Date.now()
  const base = { dir: opts.dir, file_count: opts.files.length }
  // `:(literal)` keeps `* [ ] ?` in a filename from turning into a glob that
  // would sweep neighbouring files into the note commit; pathspecs are always
  // `/`-separated, also on Windows.
  const paths = opts.files.map((p) => `:(literal)${p.replace(/\\/g, '/')}`)
  L.info('notes', 'git: start', base)

  const autoPush = opts.autoPush ?? (getSetting('note_git_auto_push') === 'true')
  if (!autoPush) {
    L.info('notes', 'git: auto push disabled, skipped', {
      ...base,
      reason: 'AUTO_PUSH_DISABLED',
      duration_ms: Date.now() - t0,
      status: 'skipped'
    })
    return { skipped: true, reason: 'AUTO_PUSH_DISABLED', committed: false, pushed: false }
  }

  const repoUrl = getSetting('note_repo_url')
  if (!repoUrl) {
    L.info('notes', 'git: no repo url, skipped', {
      ...base,
      reason: 'REPO_URL_NOT_SET',
      duration_ms: Date.now() - t0,
      status: 'skipped'
    })
    return { skipped: true, reason: 'REPO_URL_NOT_SET', committed: false, pushed: false }
  }

  // Zero pathspecs would mean "the whole index" to git — never call into git
  // without at least one file.
  if (paths.length === 0) {
    L.info('notes', 'git: no files given, skipped', {
      ...base,
      reason: 'NO_FILES',
      duration_ms: Date.now() - t0,
      status: 'skipped'
    })
    return { skipped: true, reason: 'NO_FILES', committed: false, pushed: false }
  }

  const root = await runGit(['rev-parse', '--show-toplevel'], opts.dir)
  if (root.code !== 0) {
    const error = root.missing ? 'GIT_NOT_INSTALLED' : 'GIT_NOT_A_REPO'
    L.warn('notes', `git: note folder is ${root.missing ? 'git-less' : 'not a git repo'}`, {
      ...base,
      duration_ms: Date.now() - t0,
      status: 'error',
      error
    })
    return { skipped: false, committed: false, pushed: false, error }
  }
  const toplevel = root.stdout.trim()

  // Design §3: push to the configured note_repo_url (explicit target, no
  // dependency on a pre-existing upstream).
  const pushHead = () => runGit(['push', repoUrl, 'HEAD'], toplevel)

  const add = await runGit(['add', '--', ...paths], toplevel)
  if (add.code !== 0) {
    L.warn('notes', 'git: add failed', {
      ...base,
      duration_ms: Date.now() - t0,
      exit_code: add.code,
      status: 'error',
      error: 'GIT_ADD_FAILED'
    })
    return { skipped: false, committed: false, pushed: false, error: `GIT_ADD_FAILED: ${detail(add, repoUrl)}` }
  }

  // `git diff --cached --quiet` exits 1 when something is staged, 0 when clean.
  // Scoped to our paths: the user's unrelated staged changes are not ours to commit.
  const staged = await runGit(['diff', '--cached', '--quiet', '--', ...paths], toplevel)
  if (staged.code > 1) {
    L.warn('notes', 'git: diff failed', {
      ...base,
      duration_ms: Date.now() - t0,
      exit_code: staged.code,
      status: 'error',
      error: 'GIT_DIFF_FAILED'
    })
    return {
      skipped: false,
      committed: false,
      pushed: false,
      error: `GIT_DIFF_FAILED: ${detail(staged, repoUrl)}`
    }
  }

  // Nothing new to commit: still try the push — an earlier run may have
  // committed but failed to push, and this is the only way that lands.
  if (staged.code === 0) {
    const push = await pushHead()
    if (push.code !== 0) {
      L.warn('notes', 'git: nothing staged, push failed', {
        ...base,
        duration_ms: Date.now() - t0,
        exit_code: push.code,
        status: 'error',
        error: 'GIT_PUSH_FAILED'
      })
      return {
        skipped: false,
        committed: false,
        pushed: false,
        reason: 'NOTHING_TO_COMMIT',
        error: `GIT_PUSH_FAILED: ${detail(push, repoUrl)}`
      }
    }
    L.info('notes', 'git: nothing staged, commit skipped', {
      ...base,
      duration_ms: Date.now() - t0,
      reason: 'NOTHING_TO_COMMIT',
      status: 'ok'
    })
    return { skipped: false, committed: false, pushed: true, reason: 'NOTHING_TO_COMMIT' }
  }

  // Pathspec-limited commit (= git commit --only): only our note files land in
  // this commit; anything else the user had staged stays staged.
  const message = commitMessage(opts.message)
  const commit = await runGit(['commit', '-m', message, '--', ...paths], toplevel)
  if (commit.code !== 0) {
    L.warn('notes', 'git: commit failed', {
      ...base,
      duration_ms: Date.now() - t0,
      exit_code: commit.code,
      status: 'error',
      error: 'GIT_COMMIT_FAILED'
    })
    return {
      skipped: false,
      committed: false,
      pushed: false,
      error: `GIT_COMMIT_FAILED: ${detail(commit, repoUrl)}`
    }
  }

  const head = await runGit(['rev-parse', 'HEAD'], toplevel)
  const sha = head.code === 0 ? head.stdout.trim() : undefined

  const push = await pushHead()
  if (push.code !== 0) {
    L.warn('notes', 'git: push failed', {
      ...base,
      duration_ms: Date.now() - t0,
      exit_code: push.code,
      status: 'error',
      error: 'GIT_PUSH_FAILED'
    })
    return {
      skipped: false,
      committed: true,
      pushed: false,
      commit: sha,
      error: `GIT_PUSH_FAILED: ${detail(push, repoUrl)}`
    }
  }

  L.info('notes', 'git: committed and pushed', {
    ...base,
    duration_ms: Date.now() - t0,
    status: 'success',
    commit: sha
  })
  return { skipped: false, committed: true, pushed: true, commit: sha }
}
