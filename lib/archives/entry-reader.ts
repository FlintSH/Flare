import { Readable } from 'node:stream'
import { createInflateRaw } from 'node:zlib'

import type { ArchiveIndex, IndexedEntry } from './archive-index'
import type { ByteSource } from './byte-source'
import { openGzipRange } from './gzip-reader'
import { sliceStream } from './stream-slice'
import { zipDataOffset } from './zip-reader'

/**
 * Decoded bytes {@link openEntryRange} discards before `start`: a deflated ZIP
 * entry decodes from its first byte, and a gzip stream from the closest
 * access point. TAR and stored ZIP data is read directly.
 */
export function discardedBefore(
  index: ArchiveIndex,
  entry: IndexedEntry,
  start: number,
  end: number
) {
  if (index.format === 'tar') return 0
  if (index.format === 'zip') return entry.method === 0 ? 0 : start
  const from = entry.offset + start
  return from - (index.gzip?.resumeFor(from, entry.offset + end)?.output ?? 0)
}

/**
 * Open `[start, end)` of an entry's uncompressed bytes. A whole-member read of
 * a ZIP entry is verified against its CRC-32.
 */
export async function openEntryRange(
  source: ByteSource,
  index: ArchiveIndex,
  entry: IndexedEntry,
  start: number,
  end: number
): Promise<Readable> {
  // A ZIP entry that declares no bytes still has to prove its data is empty.
  if (end <= start && (index.format !== 'zip' || entry.size))
    return Readable.from([], { objectMode: false })
  if (index.format === 'tar')
    return source.stream(entry.offset + start, entry.offset + end)
  if (index.format !== 'zip')
    return openGzipRange(
      source,
      index.gzip,
      entry.offset + start,
      entry.offset + end
    )
  const dataOffset = await zipDataOffset(source, index, entry)
  const whole = start === 0 && end === entry.size
  const verify = whole ? { crc32: entry.crc32 ?? 0 } : undefined
  if (entry.method === 0 && !whole)
    return source.stream(dataOffset + start, dataOffset + end)
  const compressed = entry.compressedSize ?? 0
  const input = compressed
    ? await source.stream(dataOffset, dataOffset + compressed)
    : Readable.from([], { objectMode: false })
  const decoder = entry.method && compressed ? createInflateRaw() : null
  return sliceStream(input, decoder, start, end - start, verify)
}
