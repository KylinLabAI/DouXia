import { describe, it, expect, vi } from 'vitest'
import { readdirSync } from 'fs'
import { join } from 'path'

vi.mock('../src/shared/logger', () => ({
  info: vi.fn(),
  warn: vi.fn(),
  error: vi.fn(),
  debug: vi.fn(),
  detail: vi.fn(),
  clog: vi.fn()
}))

import {
  alignFolderTargets,
  displayTitle,
  navRow,
  prepareFiles,
  resolveShape,
  safeRelPath,
  sanitizeSlug,
  isInsideRoot,
  validateManifest,
  type NoteManifest,
  type NoteShape
} from '../src/main/notes/format'

const manifest = (files: { rel_path: string; content: string }[]): NoteManifest => ({
  title: '测试主题',
  topic_slug: 'test-topic',
  files
})

describe('resolveShape (plan §4.3)', () => {
  it('honours an explicitly requested shape over the model answer', () => {
    expect(resolveShape('brief', 'folder')).toBe('brief')
    expect(resolveShape('folder', 'single')).toBe('folder')
    expect(resolveShape('single', 'folder')).toBe('single')
  })

  it('lets auto follow the format the model declared', () => {
    expect(resolveShape('auto', 'folder')).toBe('folder')
    expect(resolveShape('auto', 'brief')).toBe('brief')
  })

  it('falls back to single when auto has no usable format', () => {
    expect(resolveShape('auto', undefined)).toBe('single')
    expect(resolveShape('auto', '')).toBe('single')
    expect(resolveShape('auto', 'nonsense')).toBe('single')
  })
})

describe('validateManifest', () => {
  it('accepts a folder manifest with README.md and a numbered document', () => {
    const m = manifest([
      { rel_path: 'README.md', content: '# T' },
      { rel_path: '01-overview.md', content: '# Overview' }
    ])
    expect(validateManifest(m, 'folder')).toEqual([])
  })

  it('requires README.md for the folder shape', () => {
    const m = manifest([{ rel_path: '01-overview.md', content: '# Overview' }])
    expect(validateManifest(m, 'folder')).toContain('FOLDER_README_MISSING')
  })

  it('requires a numbered document for the folder shape', () => {
    const m = manifest([
      { rel_path: 'README.md', content: '# T' },
      { rel_path: 'notes.md', content: '# N' }
    ])
    expect(validateManifest(m, 'folder')).toContain('FOLDER_NUMBERED_DOC_MISSING')
  })

  it('only counts README.md and numbered docs at the topic root (plan §4.3)', () => {
    // `../README.md` is rejected by safeRelPath, so it must not satisfy the
    // root README requirement even though its basename is README.md.
    const escaped = manifest([
      { rel_path: '../README.md', content: '# T' },
      { rel_path: '01-overview.md', content: '# Overview' }
    ])
    expect(validateManifest(escaped, 'folder')).toEqual(['FOLDER_README_MISSING'])
    // Neither does a README/numbered doc nested in a subdirectory.
    const nested = manifest([
      { rel_path: 'sub/README.md', content: '# T' },
      { rel_path: 'sub/01-overview.md', content: '# Overview' }
    ])
    expect(validateManifest(nested, 'folder')).toEqual([
      'FOLDER_README_MISSING',
      'FOLDER_NUMBERED_DOC_MISSING'
    ])
  })

  it('requires exactly one file for brief and single', () => {
    const two = manifest([
      { rel_path: 'a.md', content: 'a' },
      { rel_path: 'b.md', content: 'b' }
    ])
    expect(validateManifest(two, 'single')).toEqual(['SINGLE_SINGLE_FILE_ONLY'])
    expect(validateManifest(two, 'brief')).toEqual(['BRIEF_SINGLE_FILE_ONLY'])
    expect(validateManifest(manifest([{ rel_path: 'a.md', content: 'a' }]), 'brief')).toEqual([])
  })
})

describe('safeRelPath / sanitizeSlug', () => {
  it('rejects traversal, absolute and drive-letter paths', () => {
    expect(safeRelPath('../evil.md')).toBeNull()
    expect(safeRelPath('a/../../evil.md')).toBeNull()
    expect(safeRelPath('/tmp/evil.md')).toBeNull()
    expect(safeRelPath('C:\\evil.md')).toBeNull()
    expect(safeRelPath('')).toBeNull()
  })

  it('normalizes separators and appends the .md extension', () => {
    expect(safeRelPath('sub\\note')).toBe('sub/note.md')
    expect(safeRelPath('01-overview.md')).toBe('01-overview.md')
  })

  it('always produces a non-empty kebab slug', () => {
    expect(sanitizeSlug('Web 安全 总览')).toBe('web')
    expect(sanitizeSlug('')).toBe('note')
    expect(sanitizeSlug('---')).toBe('note')
  })

  it('disambiguates CJK-only titles with a deterministic hash suffix', () => {
    const a = sanitizeSlug('网络安全')
    const b = sanitizeSlug('前端性能')
    expect(a).toMatch(/^note-[0-9a-f]{8}$/)
    expect(b).toMatch(/^note-[0-9a-f]{8}$/)
    expect(a).not.toBe(b)
    expect(sanitizeSlug('网络安全')).toBe(a)
  })
})

describe('displayTitle / navRow (port of add_bottom_nav.py)', () => {
  it('prefers the H1 heading', () => {
    expect(displayTitle('# 核心概念\n\n正文', '02-core-concepts.md')).toBe('核心概念')
  })

  it('falls back to the front-matter title, then the filename', () => {
    expect(displayTitle('---\ntitle: "My Topic"\n---\nbody', '01-x.md')).toBe('My Topic')
    expect(displayTitle('no heading here', '01-overview-and-context.md')).toBe(
      'Overview-and-Context'
    )
  })

  it('links the first file back to README', () => {
    expect(navRow(null, { file: '02-core-concepts.md', title: 'Core Concepts' })).toBe(
      '| [← Back to README](README.md) | [Next: Core Concepts →](02-core-concepts.md) |'
    )
  })

  it('links the last file back to README', () => {
    expect(navRow({ file: '05-use-cases.md', title: 'Use Cases' }, null)).toBe(
      '| [← Previous: Use Cases](05-use-cases.md) | [Back to README →](README.md) |'
    )
  })

  it('links a lone numbered document back to README on both sides', () => {
    expect(navRow(null, null)).toBe(
      '| [← Back to README](README.md) | [Back to README →](README.md) |'
    )
  })

  it('links a middle file to both neighbours', () => {
    expect(
      navRow(
        { file: '01-overview.md', title: 'Overview' },
        { file: '03-workflow.md', title: 'Workflow' }
      )
    ).toBe(
      '| [← Previous: Overview](01-overview.md) | [Next: Workflow →](03-workflow.md) |'
    )
  })
})

describe('prepareFiles', () => {
  const folderManifest = () =>
    manifest([
      { rel_path: 'README.md', content: '# 主题\n\n阅读路径' },
      { rel_path: '01-overview.md', content: '# Overview\n\n正文' },
      { rel_path: '02-core-concepts.md', content: '# Core Concepts\n\n正文' },
      { rel_path: '03-workflow.md', content: '# Workflow\n\n正文' }
    ])

  it('appends bottom navigation to every numbered document, never to README', () => {
    const { files, errors } = prepareFiles(folderManifest(), 'folder')
    expect(errors).toEqual([])

    const byName = Object.fromEntries(files.map((f) => [f.rel_path, f.content]))
    expect(byName['README.md']).not.toContain('|:---|---:|')

    expect(byName['01-overview.md']).toContain(
      '| [← Back to README](README.md) | [Next: Core Concepts →](02-core-concepts.md) |'
    )
    expect(byName['02-core-concepts.md']).toContain(
      '| [← Previous: Overview](01-overview.md) | [Next: Workflow →](03-workflow.md) |'
    )
    expect(byName['03-workflow.md']).toContain(
      '| [← Previous: Core Concepts](02-core-concepts.md) | [Back to README →](README.md) |'
    )
    expect(byName['01-overview.md'].trimEnd().endsWith('|:---|---:|')).toBe(true)
  })

  it('is idempotent — a file that already has the block keeps exactly one', () => {
    const first = prepareFiles(folderManifest(), 'folder')
    const second = prepareFiles(manifest(first.files), 'folder')
    for (const file of second.files) {
      expect(file.content.match(/\|:---\|---:\|/g)?.length ?? 0).toBeLessThanOrEqual(1)
    }
    expect(second.files.map((f) => f.content)).toEqual(first.files.map((f) => f.content))
  })

  it('leaves brief/single output untouched', () => {
    const m = manifest([{ rel_path: '01-overview.md', content: '# Overview' }])
    const { files } = prepareFiles(m, 'single')
    expect(files[0].content).not.toContain('|:---|---:|')
  })

  it('only navigates root-level numbered documents', () => {
    const m = manifest([
      { rel_path: 'README.md', content: '# T' },
      { rel_path: '01-main.md', content: '# Main' },
      { rel_path: 'appendix/02-more.md', content: '# More' }
    ])
    const { files } = prepareFiles(m, 'folder')
    const byName = Object.fromEntries(files.map((f) => [f.rel_path, f.content]))
    // 01-main.md is the only root-level numbered document → both links hit README.
    expect(byName['01-main.md']).toContain(
      '| [← Back to README](README.md) | [Back to README →](README.md) |'
    )
    expect(byName['appendix/02-more.md']).not.toContain('|:---|---:|')
  })

  it('drops unsafe rel_paths and reports them', () => {
    const m = manifest([
      { rel_path: 'README.md', content: '# T' },
      { rel_path: '../evil.md', content: 'x' }
    ])
    const { files, errors } = prepareFiles(m, 'folder')
    expect(files.map((f) => f.rel_path)).toEqual(['README.md'])
    expect(errors).toContain('INVALID_REL_PATH: ../evil.md')
  })
})

describe('shape coverage', () => {
  it('supports exactly the three skill shapes', () => {
    const shapes: NoteShape[] = ['brief', 'single', 'folder']
    for (const shape of shapes) {
      expect(resolveShape(shape, undefined)).toBe(shape)
    }
  })
})

describe('isInsideRoot (TODO-006 §1: notes:open-file path guard)', () => {
  it('accepts a legal rel_path and rejects traversal on posix', () => {
    expect(isInsideRoot('/u/notes', '/u/notes/e2e-topic/note.md')).toBe(true)
    expect(isInsideRoot('/u/notes', '/u/notes/note.md')).toBe(true)
    expect(isInsideRoot('/u/notes', '/u/notes')).toBe(true)
    expect(isInsideRoot('/u/notes', '/u/other/note.md')).toBe(false)
    expect(isInsideRoot('/u/notes', '/u/notes/../escape.md')).toBe(false)
  })

  // The P1 regression: `path.resolve` returns backslashes on win32, so the old
  // `startsWith(root + '/')` guard rejected EVERY valid rel_path there and
  // 「预览」could never open a file. Re-run the guard under win32 semantics.
  it('accepts a legal rel_path under win32 semantics (P1 regression)', async () => {
    vi.resetModules()
    vi.doMock('path', async () => {
      const actual: any = await vi.importActual('path')
      return { ...actual.win32, default: actual.win32 }
    })
    try {
      // Self-check: without the win32 path semantics in effect these assertions
      // would also hold on posix (a backslash is just a character there).
      const mockedPath: any = await import('path')
      expect(mockedPath.sep).toBe('\\')
      const win32Guard = await import('../src/main/notes/format')
      expect(win32Guard.isInsideRoot('C:\\Users\\kylin\\notes', 'C:\\Users\\kylin\\notes\\e2e-topic\\note.md')).toBe(true)
      expect(win32Guard.isInsideRoot('C:\\Users\\kylin\\notes', 'C:\\Users\\kylin\\notes\\note.md')).toBe(true)
      expect(win32Guard.isInsideRoot('C:\\Users\\kylin\\notes', 'C:\\Users\\kylin\\notes\\..\\escape.md')).toBe(false)
      expect(win32Guard.isInsideRoot('C:\\Users\\kylin\\notes', 'D:\\other\\note.md')).toBe(false)
    } finally {
      vi.doUnmock('path')
      vi.resetModules()
    }
  })
})

describe('packaged skill assets (plan §4.1)', () => {
  it('ships SKILL.md and all four references, visual-assets.md included', () => {
    const skillDir = join(__dirname, '..', 'src', 'main', 'skills', 'create-knowledge-doc')
    expect(readdirSync(skillDir)).toContain('SKILL.md')
    const references = readdirSync(join(skillDir, 'references'))
    for (const file of [
      'simple-brief-doc-format.md',
      'single-doc-format.md',
      'folder-based-guide-format.md',
      'visual-assets.md'
    ]) {
      expect(references).toContain(file)
    }
  })
})

// TODO-013: regenerate pins the file names the record already points at, so a
// renamed model answer overwrites its predecessor instead of being saved
// alongside it.
describe('alignFolderTargets (TODO-013)', () => {
  it('pairs by bucket: README with README, numbered docs in name order', () => {
    const aligned = alignFolderTargets(
      ['README.md', '01-a.md', '02-b.md'],
      ['README.md', '01-a.md', '02-b.md']
    )
    expect(aligned).toEqual([0, 1, 2])
  })

  it('pairs renamed files by their role, not by arrival order', () => {
    // The model reorders the manifest and renames both numbered docs.
    const aligned = alignFolderTargets(
      ['02-renamed.md', 'README.md', '01-renamed.md'],
      ['README.md', '01-a.md', '02-b.md']
    )
    // 02-renamed.md takes 02-b.md, README.md takes README.md, 01-renamed.md takes 01-a.md.
    expect(aligned).toEqual([2, 0, 1])
  })

  it('is a full bijection when the counts match, even for un-numbered names', () => {
    const aligned = alignFolderTargets(['old-name.md', 'second.md'], ['new-name.md', 'other.md'])
    expect(aligned).toEqual([0, 1])
  })

  it('leaves extras unassigned when the model returns more files than recorded', () => {
    const aligned = alignFolderTargets(['README.md', '01-a.md', 'extra.md'], ['README.md', '01-a.md'])
    expect(aligned[0]).toBe(0)
    expect(aligned[1]).toBe(1)
    expect(aligned[2]).toBeNull()
  })

  it('leaves recorded files unpaired when the model returns fewer', () => {
    const aligned = alignFolderTargets(['README.md'], ['README.md', '01-a.md', '02-b.md'])
    expect(aligned).toEqual([0])
  })

  it('returns all nulls when nothing was recorded', () => {
    expect(alignFolderTargets(['a.md', 'b.md'], [])).toEqual([null, null])
  })

  it('buckets subdirectory paths under "other" instead of matching a root README', () => {
    const aligned = alignFolderTargets(['sub/README.md', 'README.md'], ['README.md', 'sub/README.md'])
    // Root README pairs with the root README; the nested one falls through to "other".
    expect(aligned[1]).toBe(0)
  })
})
