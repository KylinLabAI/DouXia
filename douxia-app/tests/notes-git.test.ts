import { describe, it, expect, beforeEach, afterAll, vi } from 'vitest'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

const { settings } = vi.hoisted(() => ({ settings: {} as Record<string, string | null> }))
vi.mock('../src/main/database', () => ({
  getSetting: (key: string) => (key in settings ? settings[key] : null)
}))
vi.mock('../src/shared/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  clog: vi.fn()
}))

import { syncNoteRepo } from '../src/main/notes/git'

const tmpDirs: string[] = []

function git(args: string[], cwd: string): string {
  return execFileSync('git', args, {
    cwd,
    encoding: 'utf-8',
    env: {
      ...process.env,
      GIT_AUTHOR_NAME: 'Test',
      GIT_AUTHOR_EMAIL: 'test@example.com',
      GIT_COMMITTER_NAME: 'Test',
      GIT_COMMITTER_EMAIL: 'test@example.com'
    }
  })
}

/** A bare remote plus a clone whose local commits have an upstream. */
function makeCloneRepo(): { bare: string; repo: string } {
  const root = mkdtempSync(join(tmpdir(), 'douxia-notes-git-'))
  tmpDirs.push(root)
  const bare = join(root, 'remote.git')
  const repo = join(root, 'work')
  git(['init', '--bare', bare], root)
  git(['clone', bare, repo], root)
  git(['config', 'user.email', 'test@example.com'], repo)
  git(['config', 'user.name', 'Test'], repo)
  writeFileSync(join(repo, 'README.md'), '# notes\n', 'utf-8')
  git(['add', 'README.md'], repo)
  git(['commit', '-m', 'chore: init'], repo)
  git(['push', '-u', 'origin', 'HEAD'], repo)
  return { bare, repo }
}

/** git init + remote add, but no upstream branch configured. */
function makeNoUpstreamRepo(): { bare: string; repo: string } {
  const root = mkdtempSync(join(tmpdir(), 'douxia-notes-git-'))
  tmpDirs.push(root)
  const bare = join(root, 'remote.git')
  const repo = join(root, 'work')
  git(['init', '--bare', bare], root)
  git(['init', repo], root)
  git(['config', 'user.email', 'test@example.com'], repo)
  git(['config', 'user.name', 'Test'], repo)
  git(['remote', 'add', 'origin', bare], repo)
  return { bare, repo }
}

describe('syncNoteRepo', () => {
  beforeEach(() => {
    Object.keys(settings).forEach((k) => delete settings[k])
  })

  afterAll(() => {
    for (const d of tmpDirs) rmSync(d, { recursive: true, force: true })
  })

  it('skips when note_git_auto_push is off', async () => {
    settings['note_git_auto_push'] = 'false'
    settings['note_repo_url'] = 'https://example.invalid/notes.git'

    const result = await syncNoteRepo({ dir: '/tmp', files: [], message: 'x' })

    expect(result.skipped).toBe(true)
    expect(result.reason).toBe('AUTO_PUSH_DISABLED')
    expect(result.committed).toBe(false)
  })

  it('skips when note_repo_url is empty (local-only mode)', async () => {
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = ''

    const result = await syncNoteRepo({ dir: '/tmp', files: [], message: 'x' })

    expect(result.skipped).toBe(true)
    expect(result.reason).toBe('REPO_URL_NOT_SET')
  })

  it('reports GIT_NOT_A_REPO for a plain folder', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'douxia-notes-git-plain-'))
    tmpDirs.push(dir)
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = 'https://example.invalid/notes.git'

    const result = await syncNoteRepo({ dir, files: [join(dir, 'a.md')], message: 'x' })

    expect(result.skipped).toBe(false)
    expect(result.committed).toBe(false)
    expect(result.error).toContain('GIT_NOT_A_REPO')
  })

  it('commits and pushes to the configured repo URL of a cloned repo', async () => {
    const { bare, repo } = makeCloneRepo()
    writeFileSync(join(repo, 'note.md'), '# note\n', 'utf-8')
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = bare

    const result = await syncNoteRepo({ dir: repo, files: [join(repo, 'note.md')], message: '测试笔记' })

    expect(result.error).toBeUndefined()
    expect(result.committed).toBe(true)
    expect(result.pushed).toBe(true)
    expect(result.commit).toMatch(/^[0-9a-f]{7,40}$/)
    expect(git(['rev-list', '--count', '--all'], bare).trim()).toBe('2')
    expect(git(['log', '--oneline', '--all'], bare)).toContain('docs(notes): 测试笔记')
  })

  it('pushes to the configured repo URL even when there is no upstream', async () => {
    const { bare, repo } = makeNoUpstreamRepo()
    writeFileSync(join(repo, 'note.md'), '# note\n', 'utf-8')
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = bare

    const result = await syncNoteRepo({ dir: repo, files: [join(repo, 'note.md')], message: 'first' })

    expect(result.error).toBeUndefined()
    expect(result.committed).toBe(true)
    expect(result.pushed).toBe(true)
    expect(git(['rev-list', '--count', '--all'], bare).trim()).toBe('1')
    expect(git(['log', '--oneline', '--all'], bare)).toContain('docs(notes): first')
  })

  it('does not sweep the user\'s unrelated staged changes into the note commit', async () => {
    const { bare, repo } = makeCloneRepo()
    writeFileSync(join(repo, 'note.md'), '# note\n', 'utf-8')
    writeFileSync(join(repo, 'unrelated.md'), 'user work\n', 'utf-8')
    git(['add', 'unrelated.md'], repo)
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = bare

    const result = await syncNoteRepo({ dir: repo, files: [join(repo, 'note.md')], message: 'scoped' })

    expect(result.error).toBeUndefined()
    expect(result.committed).toBe(true)
    expect(result.pushed).toBe(true)

    const committed = git(['show', '--pretty=format:', '--name-only', 'HEAD'], repo).trim()
    expect(committed.split('\n').filter(Boolean).sort()).toEqual(['note.md'])
    // The user's staged file is still staged, untouched.
    expect(git(['diff', '--cached', '--name-only'], repo).trim()).toBe('unrelated.md')
  })

  it('reports GIT_NOT_INSTALLED when the git binary is missing', async () => {
    const dir = mkdtempSync(join(tmpdir(), 'douxia-notes-git-nobin-'))
    tmpDirs.push(dir)
    const file = join(dir, 'a.md')
    writeFileSync(file, '# a\n', 'utf-8')
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = 'https://example.invalid/notes.git'

    const savedPath = process.env.PATH
    process.env.PATH = ''
    try {
      const result = await syncNoteRepo({ dir, files: [file], message: 'x' })
      expect(result.error).toBe('GIT_NOT_INSTALLED')
    } finally {
      process.env.PATH = savedPath
    }
  })

  it('never echoes credentials embedded in the push error', async () => {
    const { repo } = makeCloneRepo()
    writeFileSync(join(repo, 'note.md'), '# note\n', 'utf-8')
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = 'https://user:super-secret@127.0.0.1:1/notes.git'

    const result = await syncNoteRepo({ dir: repo, files: [join(repo, 'note.md')], message: 'creds' })

    expect(result.error).toContain('GIT_PUSH_FAILED')
    expect(result.error).not.toContain('super-secret')
    expect(result.error).not.toContain('user:super-secret')
  })

  it('reports NO_FILES instead of letting an empty pathspec mean the whole index', async () => {
    const { bare, repo } = makeCloneRepo()
    writeFileSync(join(repo, 'unrelated.md'), 'user work\n', 'utf-8')
    git(['add', 'unrelated.md'], repo)
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = bare

    const result = await syncNoteRepo({ dir: repo, files: [], message: 'x' })

    expect(result.skipped).toBe(true)
    expect(result.reason).toBe('NO_FILES')
    expect(result.committed).toBe(false)
    // the user's staged file is still staged, not swept into a commit
    expect(git(['diff', '--cached', '--name-only'], repo).trim()).toBe('unrelated.md')
    expect(git(['rev-list', '--count', 'HEAD'], repo).trim()).toBe('1')
  })

  it('commits when the note folder is a subdirectory of the note repo', async () => {
    const { bare, repo } = makeCloneRepo()
    const notesDir = join(repo, 'notes')
    mkdirSync(notesDir, { recursive: true })
    const file = join(notesDir, 'sub-note.md')
    writeFileSync(file, '# sub\n', 'utf-8')
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = bare

    const result = await syncNoteRepo({ dir: notesDir, files: [file], message: 'subdir' })

    expect(result.error).toBeUndefined()
    expect(result.committed).toBe(true)
    expect(result.pushed).toBe(true)
    expect(git(['show', '--pretty=format:', '--name-only', 'HEAD'], repo).trim()).toBe(
      'notes/sub-note.md'
    )
  })

  it('does not glob-match other files when a note name contains [ ] wildcards', async () => {
    const { bare, repo } = makeCloneRepo()
    writeFileSync(join(repo, 'note[a].md'), '# ours\n', 'utf-8')
    writeFileSync(join(repo, 'noteb.md'), 'unrelated\n', 'utf-8')
    git(['add', 'noteb.md'], repo)
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = bare

    const result = await syncNoteRepo({ dir: repo, files: [join(repo, 'note[a].md')], message: 'wildcard' })

    expect(result.error).toBeUndefined()
    expect(result.committed).toBe(true)
    expect(git(['show', '--pretty=format:', '--name-only', 'HEAD'], repo).trim()).toBe('note[a].md')
    expect(git(['diff', '--cached', '--name-only'], repo).trim()).toBe('noteb.md')
  })

  it('skips the commit but still pushes when nothing changed (retry path)', async () => {
    const { bare, repo } = makeCloneRepo()
    writeFileSync(join(repo, 'note.md'), '# note\n', 'utf-8')
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = bare

    const first = await syncNoteRepo({ dir: repo, files: [join(repo, 'note.md')], message: 'first' })
    expect(first.committed).toBe(true)

    // Second run, identical content: nothing to commit, but the push is still attempted.
    const second = await syncNoteRepo({ dir: repo, files: [join(repo, 'note.md')], message: 'again' })
    expect(second.committed).toBe(false)
    expect(second.pushed).toBe(true)
    expect(second.reason).toBe('NOTHING_TO_COMMIT')
    expect(second.error).toBeUndefined()
  })

  it('does not create a commit when nothing is staged', async () => {
    const { bare, repo } = makeCloneRepo()
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = bare

    // README.md is already committed and unchanged → nothing to commit, but the
    // push is still attempted (and is a no-op against an up-to-date remote).
    const result = await syncNoteRepo({ dir: repo, files: [join(repo, 'README.md')], message: 'x' })

    expect(result.committed).toBe(false)
    expect(result.pushed).toBe(true)
    expect(result.reason).toBe('NOTHING_TO_COMMIT')
    expect(result.error).toBeUndefined()
  })

  it('reports GIT_PUSH_FAILED without rolling back the local commit', async () => {
    const { repo } = makeCloneRepo()
    writeFileSync(join(repo, 'note.md'), '# note\n', 'utf-8')
    settings['note_git_auto_push'] = 'true'
    settings['note_repo_url'] = 'https://127.0.0.1:1/unreachable.git'

    // Point the upstream at an unreachable URL; the commit must still land.
    git(['remote', 'set-url', 'origin', 'https://127.0.0.1:1/unreachable.git'], repo)

    const result = await syncNoteRepo({ dir: repo, files: [join(repo, 'note.md')], message: 'push fail' })

    expect(result.committed).toBe(true)
    expect(result.pushed).toBe(false)
    expect(result.error).toContain('GIT_PUSH_FAILED')
    expect(git(['log', '-1', '--pretty=%s'], repo).trim()).toBe('docs(notes): push fail')
  })
})
