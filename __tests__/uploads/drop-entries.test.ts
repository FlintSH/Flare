import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  type DropSnapshot,
  createDropScans,
  folderSegmentsOf,
  itemsFromFileList,
  readDropSnapshot,
  uniqueFolderPaths,
} from '@/lib/uploads/drop-entries'

function fakeFileEntry(
  name: string,
  bytes = 'hi',
  fail = false
): FileSystemFileEntry {
  return {
    isFile: true,
    isDirectory: false,
    name,
    fullPath: `/${name}`,
    filesystem: {} as FileSystem,
    getParent: () => {},
    file(success: (file: File) => void, error?: (err: DOMException) => void) {
      if (fail) {
        error?.(new DOMException('Unreadable', 'NotReadableError'))
        return
      }
      success(new File([bytes], name, { type: 'text/plain' }))
    },
  } as unknown as FileSystemFileEntry
}

/**
 * Simulates Chromium's FileSystemDirectoryReader which returns at most 100
 * entries per readEntries() call and requires looping until an empty batch.
 */
function fakeDirectoryEntry(
  name: string,
  children: FileSystemEntry[],
  batchSize = 100
): FileSystemDirectoryEntry {
  return {
    isFile: false,
    isDirectory: true,
    name,
    fullPath: `/${name}`,
    filesystem: {} as FileSystem,
    getParent: () => {},
    createReader() {
      let offset = 0
      return {
        readEntries(success: (entries: FileSystemEntry[]) => void) {
          const slice = children.slice(offset, offset + batchSize)
          offset += slice.length
          success(slice)
        },
      } as unknown as FileSystemDirectoryReader
    },
  } as unknown as FileSystemDirectoryEntry
}

describe('folder drop traversal', () => {
  it('reads all 1,050 files across paginated readEntries() batches without truncating at 100', async () => {
    const entries = Array.from({ length: 1050 }, (_, i) =>
      fakeFileEntry(`file-${String(i).padStart(4, '0')}.txt`)
    )
    const root = fakeDirectoryEntry('BulkFolder', entries, 100)
    const progress = vi.fn()

    const result = await readDropSnapshot(
      { entries: [root], files: [] },
      { onProgress: progress }
    )

    expect(result.hadFolders).toBe(true)
    expect(result.unreadable).toBe(0)
    expect(result.items).toHaveLength(1050)
    expect(result.items[0]?.relativePath).toBe('BulkFolder/file-0000.txt')
    expect(result.items[1049]?.relativePath).toBe('BulkFolder/file-1049.txt')
    expect(progress).toHaveBeenCalled()
  })

  it('recursively traverses nested subdirectories and preserves relative paths', async () => {
    const deep = fakeDirectoryEntry('Japan', [fakeFileEntry('fuji.jpg')])
    const year = fakeDirectoryEntry('2026', [deep, fakeFileEntry('notes.md')])
    const root = fakeDirectoryEntry('Photos', [
      year,
      fakeFileEntry('cover.png'),
    ])

    const result = await readDropSnapshot({ entries: [root], files: [] })

    expect(result.hadFolders).toBe(true)
    expect(result.items.map((item) => item.relativePath).sort()).toEqual([
      'Photos/2026/Japan/fuji.jpg',
      'Photos/2026/notes.md',
      'Photos/cover.png',
    ])
    expect(uniqueFolderPaths(result.items)).toEqual([
      ['Photos'],
      ['Photos', '2026'],
      ['Photos', '2026', 'Japan'],
    ])
  })

  it('counts unreadable entries without aborting the rest of the folder', async () => {
    const root = fakeDirectoryEntry('Mixed', [
      fakeFileEntry('good-1.txt'),
      fakeFileEntry('broken.bin', '', true),
      fakeFileEntry('good-2.txt'),
    ])

    const result = await readDropSnapshot({ entries: [root], files: [] })

    expect(result.items.map((i) => i.file.name)).toEqual([
      'good-1.txt',
      'good-2.txt',
    ])
    expect(result.unreadable).toBe(1)
  })

  it('stops cleanly when cancelled via AbortSignal', async () => {
    const entries = Array.from({ length: 500 }, (_, i) =>
      fakeFileEntry(`f-${i}.txt`)
    )
    const root = fakeDirectoryEntry('Big', entries, 100)
    const controller = new AbortController()
    controller.abort()

    const result = await readDropSnapshot(
      { entries: [root], files: [] },
      { signal: controller.signal }
    )

    expect(result.items).toHaveLength(0)
  })

  it('falls back to plain File[] and reads webkitRelativePath when entries are absent', async () => {
    const a = new File(['a'], 'a.txt', { type: 'text/plain' })
    Object.defineProperty(a, 'webkitRelativePath', {
      value: 'Docs/Sub/a.txt',
    })
    const b = new File(['b'], 'b.txt', { type: 'text/plain' })

    const snapshot: DropSnapshot = { entries: [], files: [a, b] }
    const result = await readDropSnapshot(snapshot)

    expect(result.hadFolders).toBe(true)
    expect(result.items).toEqual([
      { file: a, relativePath: 'Docs/Sub/a.txt' },
      { file: b, relativePath: null },
    ])
    expect(itemsFromFileList([a, b])).toEqual(result.items)
    expect(folderSegmentsOf('Docs/Sub/a.txt')).toEqual(['Docs', 'Sub'])
    expect(folderSegmentsOf(null)).toEqual([])
  })
})

describe('drops one after another', () => {
  /** A folder whose listing the test answers. */
  function slowFolder(name: string, files: string[]) {
    let answer = () => {}
    const folder = {
      ...fakeDirectoryEntry(name, []),
      createReader() {
        let listed = false
        return {
          readEntries(success: (entries: FileSystemEntry[]) => void) {
            if (listed) return success([])
            listed = true
            answer = () => success(files.map((file) => fakeFileEntry(file)))
          },
        }
      },
    } as unknown as FileSystemDirectoryEntry
    return {
      snapshot: { entries: [folder], files: [] } satisfies DropSnapshot,
      answer: () => answer(),
    }
  }
  const names = (result: Awaited<ReturnType<typeof readDropSnapshot>> | null) =>
    result && result.items.map((item) => item.relativePath)

  beforeEach(() => {
    vi.useFakeTimers()
  })
  afterEach(() => {
    vi.useRealTimers()
  })

  it('keeps the first folder’s files when a second is dropped during its scan', async () => {
    const show = vi.fn()
    const scans = createDropScans(show)
    const first = slowFolder('First', ['a.txt', 'b.txt'])
    const second = slowFolder('Second', ['c.txt'])
    const readingFirst = scans.read(first.snapshot)
    const readingSecond = scans.read(second.snapshot)
    vi.advanceTimersByTime(150)
    expect(show).toHaveBeenLastCalledWith({ found: 0 })

    second.answer()
    expect(names(await readingSecond)).toEqual(['Second/c.txt'])
    expect(show).toHaveBeenLastCalledWith({ found: 0 })
    first.answer()
    expect(names(await readingFirst)).toEqual(['First/a.txt', 'First/b.txt'])
    expect(show).toHaveBeenLastCalledWith(null)
  })

  it('cancels every scan and reads the next drop', async () => {
    const show = vi.fn()
    const scans = createDropScans(show)
    const first = slowFolder('First', ['a.txt'])
    const second = slowFolder('Second', ['b.txt'])
    const reading = [scans.read(first.snapshot), scans.read(second.snapshot)]
    scans.cancel()
    vi.advanceTimersByTime(150)
    expect(show).toHaveBeenLastCalledWith(null)
    first.answer()
    second.answer()
    expect(await Promise.all(reading)).toEqual([null, null])

    const third = slowFolder('Third', ['c.txt'])
    const readingThird = scans.read(third.snapshot)
    third.answer()
    expect(names(await readingThird)).toEqual(['Third/c.txt'])
  })
})
