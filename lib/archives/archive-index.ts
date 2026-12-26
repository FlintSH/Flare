import { promisify } from 'node:util'
import { gzip } from 'node:zlib'

import { formatBytes } from '@/lib/utils'

import { ManifestBuilder } from './codec'
import { ArchiveError } from './errors'
import type { GzipSeekIndex } from './gzip-reader'
import {
  ARCHIVE_BROWSE_LIMITS,
  ARCHIVE_LIMITS,
  type ArchiveEntry,
  type ArchiveEntryIssue,
  type ArchiveExtraction,
  type ArchiveFormat,
  type ArchiveListing,
  type ArchiveListingProgress,
  type ArchiveTruncation,
} from './shared'

/** One listed member plus the internal coordinates needed to read it later. */
export interface IndexedEntry extends Omit<ArchiveEntry, 'diskPath'> {
  /** ZIP: local header offset. TAR: data offset in the uncompressed TAR stream. */
  offset: number
  /** ZIP only. */
  method?: number
  crc32?: number
  compressedSize?: number
  /** ZIP data offset, resolved from the local header on first read. */
  dataOffset?: number
  /** Inline media type detected from the entry's own bytes; null when none. */
  mediaType?: string | null
}

/**
 * Largest estimated in-memory size of one listing, half of the listing cache,
 * so a finished listing always fits. Listings stop with `truncated: 'size'`.
 */
export const ARCHIVE_INDEX_MAX_BYTES = 64 * 1024 ** 2

/**
 * Estimated memory for one listed entry: the entry object, plus its share of
 * the finished listing's JSON, which is whole for a moment before it's packed.
 */
function entryCost(path: string) {
  return 240 + 5 * path.length
}

const gzipAsync = promisify(gzip)

type PackedListing = Awaited<ReturnType<typeof gzipAsync>>

export class ArchiveIndex {
  readonly entries: IndexedEntry[] = []
  private readonly files = new Map<string, number>()
  private extraction: ArchiveExtraction | null = null
  private packed: PackedListing | Promise<PackedListing> | null = null
  private entryBytes = 0
  fileCount = 0
  totalBytes = 0
  /** Entries the archive declares; ZIP knows this before every entry is read. */
  entryCount: number | null = null
  truncated: ArchiveTruncation | null = null
  complete = false
  /** Bytes of the compressed source consumed while indexing. */
  bytesRead = 0
  /** ZIP central directory start; entry data must end before it. */
  dataEnd: number
  /** TAR written without a ustar or GNU signature, which extraction rejects. */
  legacyTar = false
  gzip: GzipSeekIndex | null = null

  constructor(
    readonly format: ArchiveFormat,
    readonly archiveBytes: number,
    readonly maxBytes = ARCHIVE_INDEX_MAX_BYTES
  ) {
    this.dataEnd = archiveBytes
  }

  hasRoomFor(path: string) {
    return this.memoryBytes + entryCost(path) <= this.maxBytes
  }

  add(entry: IndexedEntry) {
    this.entries.push(entry)
    this.entryBytes += entryCost(entry.path)
    if (entry.type !== 'file') return
    // Like common unzip tools, a repeated path refers to its last copy.
    const previous = this.files.get(entry.path)
    if (previous === undefined) this.fileCount++
    else this.totalBytes -= this.entries[previous].size
    this.files.set(entry.path, this.entries.length - 1)
    this.totalBytes += entry.size
  }

  find(path: string) {
    const position = this.files.get(path)
    return position === undefined ? undefined : this.entries[position]
  }

  get memoryBytes() {
    return 2048 + (this.gzip?.memoryBytes ?? 0) + this.entryBytes
  }

  private publicEntries(after: number, limit?: number): ArchiveEntry[] {
    return this.entries
      .slice(after, limit === undefined ? undefined : after + limit)
      .map(({ path, type, size, issue }) =>
        issue ? { path, type, size, issue } : { path, type, size }
      )
  }

  /** With `limit`, one page of entries and how many the listing holds. */
  listing(after = 0, limit?: number): ArchiveListing {
    if (this.complete) this.extraction ??= assessExtraction(this)
    return {
      format: this.format,
      entries: this.publicEntries(after, limit),
      ...(limit !== undefined && { listed: this.entries.length }),
      fileCount: this.fileCount,
      totalBytes: this.totalBytes,
      archiveBytes: this.archiveBytes,
      entryCount: Math.max(this.entryCount ?? 0, this.entries.length),
      truncated: this.truncated,
      extraction: this.extraction ?? assessExtraction(this),
    }
  }

  /**
   * The answer that lists the whole archive, gzipped once and kept for repeat
   * visits. A promise until it's packed.
   */
  packedListing(): PackedListing | Promise<PackedListing> {
    this.packed ??= gzipAsync(
      JSON.stringify({ data: this.listing(), success: true })
    ).then(
      (packed) => (this.packed = packed),
      (error) => {
        this.packed = null
        throw error
      }
    )
    return this.packed
  }

  progress(after = 0, limit?: number): ArchiveListingProgress {
    return {
      status: 'indexing',
      format: this.format,
      archiveBytes: this.archiveBytes,
      bytesRead: Math.min(this.bytesRead, this.archiveBytes),
      entries: this.publicEntries(after, limit),
      entriesFound: this.entries.length,
    }
  }
}

/**
 * Display paths are relative and slash-separated. Paths that escape the
 * archive stay visible, so a listing is never silently partial, but they are
 * flagged and never served. Control and formatting characters (which can
 * disguise a name) are shown as U+FFFD; the extraction check rejects them.
 */
export function normalizeBrowsePath(raw: string): {
  path: string
  unsafe: boolean
} {
  let value = raw.replace(/[\p{Cc}\p{Cf}]/gu, '\uFFFD')
  let unsafe = false
  if (value.includes('\\')) {
    unsafe = true
    value = value.replace(/\\/g, '/')
  }
  if (/^[a-z]:/i.test(value)) {
    unsafe = true
    value = value.slice(2)
  }
  if (value.startsWith('/')) {
    unsafe = true
    value = value.replace(/^\/+/, '')
  }
  while (value.startsWith('./')) value = value.slice(2)
  // One trailing slash marks a directory; anything else is an empty segment.
  value = value.replace(/\/$/, '')
  const parts: string[] = []
  for (const part of value.split('/')) {
    if (!part || part === '.') {
      if (value) unsafe = true
      continue
    }
    if (part === '..') unsafe = true
    parts.push(part)
  }
  let path = parts.join('/')
  if (path.length > ARCHIVE_BROWSE_LIMITS.pathLength) {
    unsafe = true
    path = path.slice(0, ARCHIVE_BROWSE_LIMITS.pathLength)
  }
  return { path, unsafe }
}

const ISSUE_REASONS: Record<ArchiveEntryIssue, string> = {
  encrypted: 'it contains encrypted files',
  compression: 'it uses a compression method Flare can’t extract',
  link: 'it contains links',
  special: 'it contains special filesystem entries',
  'unsafe-path': 'it contains unsafe paths',
  sparse: 'it contains sparse files',
  damaged: 'part of it is damaged',
  incomplete: 'Flare couldn’t read the whole archive',
}

function unavailable(reason: string): ArchiveExtraction {
  return {
    available: false,
    reason: `Extract all isn’t available because ${reason}. You can still preview and download individual files.`,
  }
}

/** Explain before a request what the strict extractor would reject. */
export function assessExtraction(index: ArchiveIndex): ArchiveExtraction {
  if (!index.complete) return unavailable('Flare is still reading the archive')
  if (index.truncated)
    return unavailable('Flare couldn’t read the whole archive')
  if (index.archiveBytes > ARCHIVE_LIMITS.archiveBytes)
    return unavailable(
      `it is ${formatBytes(index.archiveBytes)}, larger than the ${formatBytes(ARCHIVE_LIMITS.archiveBytes)} extraction limit`
    )
  if (index.legacyTar)
    return unavailable('it uses an older TAR format Flare can’t extract')
  const issue = index.entries.find((entry) => entry.issue)?.issue
  if (issue) return unavailable(ISSUE_REASONS[issue])
  // The extractor's own size, path, count, and collision rules decide the rest.
  const builder = new ManifestBuilder()
  try {
    for (const entry of index.entries)
      builder.add(entry.path, entry.type, entry.size)
  } catch (error) {
    if (error instanceof ArchiveError)
      return {
        available: false,
        reason: `Extract all isn’t available. ${error.message} You can still preview and download individual files.`,
      }
    throw error
  }
  return { available: true }
}
