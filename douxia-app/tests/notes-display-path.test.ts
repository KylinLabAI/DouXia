import { describe, it, expect } from 'vitest'
import { noteDisplayPath, type NotePathSource } from '../src/shared/note-path'

/**
 * TODO-011 unit tests: the note list must show the COMPLETE path —
 * the file name for single/brief docs, the full note folder for folder
 * collections — joined at render time from `local_folder` + `rel_paths`.
 */
function row(partial: Partial<NotePathSource>): NotePathSource {
  return { local_folder: '', rel_paths: [], format: 'single', ...partial }
}

describe('noteDisplayPath', () => {
  it('single doc at the root shows the complete file path with its name', () => {
    // The TODO-011 evidence snapshot: `/Users/kylin/Desktop` + `bus-travel-app.md`.
    expect(
      noteDisplayPath(
        row({ local_folder: '/Users/kylin/Desktop', rel_paths: ['bus-travel-app.md'] })
      )
    ).toBe('/Users/kylin/Desktop/bus-travel-app.md')
  })

  it('single doc inside a topic subdir includes the subdir', () => {
    expect(
      noteDisplayPath(
        row({ local_folder: '/notes', rel_paths: ['bus-travel/note.md'], format: 'single' })
      )
    ).toBe('/notes/bus-travel/note.md')
  })

  it('brief (single-file) shape resolves to the file path too', () => {
    expect(
      noteDisplayPath(row({ local_folder: '/notes', rel_paths: ['brief.md'], format: 'brief' }))
    ).toBe('/notes/brief.md')
  })

  it('folder collection in a topic subdir shows the complete folder path', () => {
    expect(
      noteDisplayPath(
        row({ local_folder: '/Users/kylin/Desktop', rel_paths: ['docs/README.md'], format: 'folder' })
      )
    ).toBe('/Users/kylin/Desktop/docs')
  })

  it('folder collection written at the root falls back to the output root', () => {
    expect(
      noteDisplayPath(
        row({ local_folder: '/notes', rel_paths: ['README.md', '01-a.md'], format: 'folder' })
      )
    ).toBe('/notes')
  })

  it('uses backslash separators when the folder is a Windows path', () => {
    expect(
      noteDisplayPath(
        row({
          local_folder: 'C:\\Users\\kylin\\Desktop',
          rel_paths: ['bus-travel-app.md'],
          format: 'single'
        })
      )
    ).toBe('C:\\Users\\kylin\\Desktop\\bus-travel-app.md')
    expect(
      noteDisplayPath(
        row({
          local_folder: 'C:\\notes',
          rel_paths: ['docs\\README.md'],
          format: 'folder'
        })
      )
    ).toBe('C:\\notes\\docs')
  })

  it('normalizes a trailing separator on the folder', () => {
    expect(
      noteDisplayPath(row({ local_folder: '/notes/', rel_paths: ['a.md'] }))
    ).toBe('/notes/a.md')
    expect(
      noteDisplayPath(row({ local_folder: 'C:\\notes\\', rel_paths: ['a.md'] }))
    ).toBe('C:\\notes\\a.md')
  })

  it('falls back to local_folder when no file was recorded', () => {
    expect(noteDisplayPath(row({ local_folder: '/notes', rel_paths: [] }))).toBe('/notes')
    expect(noteDisplayPath(row({ local_folder: '', rel_paths: ['a.md'] }))).toBe('')
  })

  it('accepts a backslash-separated rel_path defensively', () => {
    expect(
      noteDisplayPath(row({ local_folder: '/notes', rel_paths: ['sub\\a.md'] }))
    ).toBe('/notes/sub/a.md')
  })
})
