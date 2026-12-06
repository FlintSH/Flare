import archiver from 'archiver'
import { once } from 'node:events'
import { ReadStream, createReadStream } from 'node:fs'
import { mkdtemp, open, readdir, rm, stat } from 'node:fs/promises'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'

import { prisma } from '@/lib/database/prisma'
import { exportEntryNamer } from '@/lib/files/export-entry-names'
import { loggers } from '@/lib/logger'
import type { StorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'
import { getStorageProviderForTarget } from '@/lib/storage/target-provider'
import { parseStorageTarget, sameStorageTarget } from '@/lib/storage/targets'
import {
  countUntilSettled,
  ensureLocalCallsAnswered,
  untilAborted,
} from '@/lib/storage/unanswered'
import { mbToBytes } from '@/lib/utils/size'

import type { ExportStage } from './export-shared'

const logger = loggers.users

/** Rows read from the database at a time, so no account is held in memory whole. */
const PAGE = 500

/** What an archive has written so far. The builder updates it in place. */
export type ArchiveProgress = {
  stage: ExportStage
  filesDone: number
  bytesDone: number
  /** The entry being written, as `files/<date>/<name>`. */
  current: string | null
  skipped: number
}

export type ArchiveTotals = { files: number; bytes: number }

const accountSelect = {
  id: true,
  name: true,
  email: true,
  createdAt: true,
  updatedAt: true,
} as const

export type ExportedAccount = NonNullable<
  Awaited<ReturnType<typeof findExportedAccount>>
>

/** The account's own fields for `user-data.json`, or null when it is gone. */
export function findExportedAccount(userId: string) {
  return prisma.user.findUnique({
    where: { id: userId },
    select: accountSelect,
  })
}

const filesUpTo = (userId: string, snapshotAt: Date) => ({
  userId,
  uploadedAt: { lte: snapshotAt },
})

/** How many stored files an export taken at `snapshotAt` reads, and their size. */
export async function archiveTotals(
  userId: string,
  snapshotAt: Date
): Promise<ArchiveTotals> {
  const { _count, _sum } = await prisma.file.aggregate({
    where: filesUpTo(userId, snapshotAt),
    _count: true,
    _sum: { size: true },
  })
  return { files: _count, bytes: Math.round(mbToBytes(_sum.size ?? 0)) }
}

/**
 * Every row a query pages to, `PAGE` at a time. Each page starts after the
 * last row of the one before by value, not by a row that must still exist,
 * so deleting a row mid-export neither ends nor shifts the paging.
 */
async function* paged<T>(
  read: (after: T | undefined) => Promise<T[]>
): AsyncGenerator<T> {
  let after: T | undefined
  for (;;) {
    const rows = await read(after)
    yield* rows
    if (rows.length < PAGE) return
    after = rows[rows.length - 1]
  }
}

// Oldest first, so the oldest copy of a repeated name keeps the plain name.
const fileOrder = [{ uploadedAt: 'asc' as const }, { id: 'asc' as const }]

function exportedFiles(userId: string, snapshotAt: Date) {
  return paged((after: { id: string; uploadedAt: Date } | undefined) =>
    prisma.file.findMany({
      where: {
        ...filesUpTo(userId, snapshotAt),
        ...(after && {
          // The range the index can seek to; the OR alone would scan every
          // earlier row again on each page.
          uploadedAt: { gte: after.uploadedAt, lte: snapshotAt },
          OR: [
            { uploadedAt: { gt: after.uploadedAt } },
            { uploadedAt: after.uploadedAt, id: { gt: after.id } },
          ],
        }),
      },
      orderBy: fileOrder,
      take: PAGE,
      select: {
        id: true,
        name: true,
        mimeType: true,
        size: true,
        visibility: true,
        uploadedAt: true,
        isOcrProcessed: true,
        ocrText: true,
        isPaste: true,
        path: true,
        storageTarget: true,
        folderId: true,
        tags: {
          where: { excluded: false },
          select: { tag: { select: { name: true } } },
        },
      },
    })
  )
}

function exportedLinks(userId: string) {
  return paged((after: { id: string } | undefined) =>
    prisma.shortenedUrl.findMany({
      where: { userId, ...(after && { id: { gt: after.id } }) },
      orderBy: { id: 'asc' },
      take: PAGE,
      select: {
        id: true,
        shortCode: true,
        targetUrl: true,
        clicks: true,
        createdAt: true,
      },
    })
  )
}

/**
 * Looks up a folder's path from the top, as `Work/Reports`. Paths are built
 * only for folders that hold exported files, and kept for the next file in
 * the same folder, so a deep tree of empty folders costs nothing.
 */
async function folderPaths(
  userId: string
): Promise<(id: string) => string | null> {
  const folders = await prisma.vaultFolder.findMany({
    where: { userId },
    select: { id: true, name: true, parentId: true },
  })
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const paths = new Map<string, string>()
  return (id) => {
    const known = paths.get(id)
    if (known !== undefined) return known
    const folder = byId.get(id)
    if (!folder) return null
    const names: string[] = []
    const seen = new Set<string>()
    // Up to the top, or to the nearest folder whose path is already known.
    let above: string | null = null
    for (
      let at: typeof folder | undefined = folder;
      at && !seen.has(at.id);
      at = at.parentId ? byId.get(at.parentId) : undefined
    ) {
      const known = at === folder ? undefined : paths.get(at.id)
      if (known !== undefined) {
        above = known
        break
      }
      seen.add(at.id)
      names.push(at.name)
    }
    const below = names.reverse().join('/')
    const path = above === null ? below : `${above}/${below}`
    paths.set(id, path)
    return path
  }
}

const indent = (json: string, spaces: number) =>
  json.replaceAll('\n', `\n${' '.repeat(spaces)}`)

/** One array item, laid out as `JSON.stringify(value, null, 2)` would. */
const jsonItem = (item: unknown, first: boolean) =>
  `${first ? '' : ',\n'}    ${indent(JSON.stringify(item, null, 2), 4)}`

/**
 * Where the files pass writes each file's record for `user-data.json`, so
 * the JSON describes the entries the ZIP actually holds without keeping a
 * large library's records in memory.
 */
async function recordSpool() {
  // Named for this process, so a later one can tell an abandoned spool.
  const directory = await mkdtemp(
    join(tmpdir(), `${SPOOL_PREFIX}${process.pid}-`)
  )
  ownSpools.add(directory)
  const path = join(directory, 'files.json')
  const handle = await open(path, 'w').catch(async (error: unknown) => {
    ownSpools.delete(directory)
    await rm(directory, { recursive: true, force: true }).catch(() => {})
    throw error
  })
  let closed = false
  let count = 0
  let buffered = ''
  const flush = async () => {
    if (!buffered) return
    const text = buffered
    buffered = ''
    // Unlike write(), writes all of it or fails, so a full disk can't leave
    // a short record behind in a ZIP that is then marked ready.
    await handle.writeFile(text)
  }
  return {
    get count() {
      return count
    },
    async add(record: unknown) {
      buffered += jsonItem(record, count === 0)
      count++
      if (buffered.length > 1 << 20) await flush()
    },
    async close() {
      await flush()
      closed = true
      await handle.close()
    },
    read: () => createReadStream(path),
    async remove() {
      if (!closed) await handle.close().catch(() => {})
      closed = true
      await rm(directory, { recursive: true, force: true }).catch(() => {})
      ownSpools.delete(directory)
    },
  }
}

const SPOOL_PREFIX = 'flare-export-'
/**
 * This process's spools; any other is another process's, or left by a crash.
 * Kept on the process, since route bundles can load their own copy of this
 * module.
 */
const ownSpools: Set<string> = ((
  globalThis as { [key: symbol]: Set<string> | undefined }
)[Symbol.for('flare.users.export-spools')] ??= new Set<string>())

/**
 * Deletes spools left by processes that stopped while exporting: they hold
 * file names and OCR text that nothing will read again.
 */
export async function removeAbandonedSpools(): Promise<void> {
  const names = await readdir(tmpdir()).catch(() => [] as string[])
  for (const name of names) {
    const pid = Number(/^flare-export-(\d+)-/.exec(name)?.[1])
    if (!pid || ownSpools.has(join(tmpdir(), name))) continue
    // A container restarted in place can give this process the PID of the
    // one that crashed, so a spool under this PID that isn't ours is stale.
    if (pid !== process.pid && running(pid)) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- startup cleanup of a few stale spools; one at a time keeps disk load low
    await rm(join(tmpdir(), name), { recursive: true, force: true }).catch(
      () => {}
    )
  }
}

function running(pid: number) {
  try {
    process.kill(pid, 0)
    return true
  } catch (error) {
    // EPERM: it exists, under another user.
    return (error as { code?: unknown }).code === 'EPERM'
  }
}

type RecordSpool = Awaited<ReturnType<typeof recordSpool>>

/**
 * `user-data.json`: the account, the file records the files pass wrote, and
 * the short links, read a page at a time.
 */
async function* accountJson(
  account: ExportedAccount,
  files: RecordSpool
): AsyncGenerator<string | Buffer> {
  yield `{\n`
  for (const [key, value] of Object.entries(account))
    yield `  ${JSON.stringify(key)}: ${JSON.stringify(value)},\n`
  if (!files.count) yield `  "files": [],\n`
  else {
    yield `  "files": [\n`
    yield* files.read()
    yield `\n  ],\n`
  }
  let first = true
  for await (const { id: _id, ...link } of exportedLinks(account.id)) {
    yield `${first ? `  "shortenedUrls": [\n` : ''}${jsonItem(link, first)}`
    first = false
  }
  yield `${first ? `  "shortenedUrls": []` : '\n  ]'}\n}`
}

// Local uploads predate the storage provider's path checks, so keep the
// original lookup: an absolute path first, then the app's uploads directory.
// Only a path that isn't there moves on; storage refusing to look fails.
async function localFilePath(
  path: string,
  signal?: AbortSignal
): Promise<string | null> {
  const at = path.indexOf('uploads/')
  const relative = at === -1 ? '' : path.slice(at + 'uploads/'.length)
  const candidates = [join('/', path)]
  // A record with nothing after `uploads/` would name the directory itself.
  if (relative) candidates.push(join(process.cwd(), 'uploads', relative))
  for (const candidate of candidates) {
    // A stopped run sends nothing more to the volume.
    signal?.throwIfAborted()
    try {
      if ((await stat(candidate)).isFile()) return candidate
    } catch (error) {
      const code = (error as { code?: unknown }).code
      if (code !== 'ENOENT' && code !== 'ENOTDIR') throw error
    }
  }
  return null
}

const stillExists = async (id: string) =>
  (await prisma.file.count({ where: { id } })) > 0

/**
 * A file whose bytes are gone, as opposed to storage that is failing. A file
 * on storage the settings no longer reach is not missing: the export fails,
 * rather than finish without it.
 */
const missing = (error: unknown) => isMissingObject(error)

/**
 * The storage a file was written to, when its record says, so files from
 * before a storage change are still read from where they are. Older records
 * that don't say are read from the current storage.
 */
function storageFor(current: StorageProvider) {
  const providers = new Map<string, Promise<StorageProvider>>()
  return (recorded: unknown): Promise<StorageProvider> => {
    const target = parseStorageTarget(recorded)
    if (!target) return Promise.resolve(current)
    if (sameStorageTarget(target, current.target))
      return Promise.resolve(current)
    const key = JSON.stringify(target)
    let provider = providers.get(key)
    if (!provider) {
      provider = getStorageProviderForTarget(target)
      providers.set(key, provider)
      // A failure is the storage's, not the file's: let the next file ask again.
      provider.catch(() => providers.delete(key))
    }
    return provider
  }
}

async function openFile(
  storage: StorageProvider,
  path: string,
  signal: AbortSignal
): Promise<Readable> {
  if (storage.kind === 's3')
    return storage.getFileStream(path, undefined, signal)
  // A local call an earlier run gave up on means the volume isn't
  // answering: another would only tie up another thread, so the run fails
  // and is tried again later.
  await ensureLocalCallsAnswered(signal)
  const localPath = await untilAborted(localFilePath(path, signal), signal)
  if (!localPath)
    throw Object.assign(new Error('File not found'), { code: 'ENOENT' })
  signal.throwIfAborted()
  const stream = createReadStream(localPath, { signal })
  // A read the volume never answers keeps its thread until the stream
  // closes, even once the run has stopped.
  const onAbort = () => {
    if (!stream.closed) countUntilSettled(once(stream, 'close'))
  }
  signal.addEventListener('abort', onAbort, { once: true })
  stream.once('close', () => signal.removeEventListener('abort', onAbort))
  // Report a missing or unreadable file now, while it can still be skipped.
  if (stream instanceof ReadStream && stream.pending) {
    try {
      await once(stream, 'open', { signal })
    } catch (error) {
      stream.destroy()
      throw error
    }
  }
  return stream
}

// Text compresses well; photos, video, audio and archives already are
// compressed, and deflating them again costs time for nothing.
const COMPRESSIBLE =
  /^(text\/|application\/(json|xml|javascript|x-ndjson|x-yaml|yaml|toml|sql|x-sh|rtf)$|image\/(svg\+xml|bmp|x-icon)$|.*\+(json|xml)$)/

const SKIPPED_NOTE =
  'These files were missing from storage, so they are not in this export:\n\n'

export type AccountArchive = {
  /** The ZIP. Reading it drives the export. */
  archive: archiver.Archiver
  progress: ArchiveProgress
  /**
   * Whether every entry and the ZIP's closing directory were written. A
   * stream that ended without it is a cut-off ZIP, whatever its reader saw.
   */
  complete: () => boolean
}

/**
 * The account's data export as one ZIP stream: the stored files uploaded up
 * to `snapshotAt`, then `user-data.json`, then `skipped-files.txt` when
 * storage could not open some. Files are opened one at a time as the archive
 * reaches them, so nothing is staged or held whole, and a slow reader slows
 * storage reads instead of filling memory. `user-data.json` comes last so it
 * describes exactly the entries written, even as the account changes.
 *
 * A file missing from storage is skipped; any other failure to open one
 * fails the archive. A file that fails part-way fails the
 * archive, which is destroyed with that error rather than ending with a cut-off
 * file. Aborting `signal` stops reading and ends the archive unfinished.
 */
export function accountArchive(
  account: ExportedAccount,
  {
    storage,
    snapshotAt,
    signal,
  }: { storage: StorageProvider; snapshotAt: Date; signal: AbortSignal }
): AccountArchive {
  const archive = archiver('zip', { zlib: { level: 6 } })
  const progress: ArchiveProgress = {
    stage: 'files',
    filesDone: 0,
    bytesDone: 0,
    current: null,
    skipped: 0,
  }
  const abort = new AbortController()
  let source: Readable | null = null
  let settled = false
  let complete = false

  const settle = (error?: Error) => {
    if (settled) return
    settled = true
    if (!error && archive.readableEnded) return
    // Close the open file before aborting, so a cancelled export is not also
    // reported as a storage stream error.
    source?.destroy()
    abort.abort(error ?? new Error('The export was cancelled'))
    archive.abort()
    // Errors the stream so its reader sees a failure, never a silently
    // truncated archive.
    if (error) archive.destroy(error)
  }

  archive.on('warning', (error) =>
    logger.warn('Data export archive warning', { code: error.code })
  )
  archive.on('error', (error) => {
    if (settled) return
    // Next.js cancels the body with ResponseAborted when the client leaves.
    if (error.name === 'AbortError' || error.name === 'ResponseAborted')
      return settle()
    logger.error('Data export archive failed', error as Error)
    settle(error)
  })
  // `close` after `end` is a finished archive; without `end`, the reader went
  // away or the archive failed.
  archive.on('close', () => settle())
  if (signal.aborted) settle()
  else signal.addEventListener('abort', () => settle(), { once: true })

  /**
   * Appends `stream` as `name` and waits until the archive has written the
   * entry, not just read the source: archiver buffers what it has read, so
   * waiting less would let a slow reader of the ZIP queue up every small
   * file in memory.
   */
  const write = async (
    stream: Readable,
    entry: archiver.EntryData & { store?: boolean }
  ) => {
    source = stream
    // archiver reads sources through its own PassThrough and never sees
    // their errors, so a source that fails part-way fails the archive.
    stream.on('error', (error) => {
      if (source === stream) settle(error)
    })
    // Entries are written one at a time, so the next one written is this.
    // Both listeners go once it is, so none build up over a large library.
    // An archive already stopped will never write it.
    if (abort.signal.aborted) {
      stream.destroy()
      return
    }
    const written = new Promise<void>((resolve) => {
      const done = () => {
        archive.off('entry', done)
        abort.signal.removeEventListener('abort', done)
        resolve()
      }
      archive.on('entry', done)
      abort.signal.addEventListener('abort', done)
    })
    archive.append(stream, entry)
    if (abort.signal.aborted) stream.destroy()
    await written
    source = null
  }

  let spool: RecordSpool | null = null
  // A stopped archive removes its spool at once, even if a read it was
  // waiting on never answers: it holds file names and OCR text.
  abort.signal.addEventListener('abort', () => void spool?.remove(), {
    once: true,
  })
  void (async () => {
    const folderPath = await folderPaths(account.id)
    spool = await recordSpool()
    if (abort.signal.aborted) return
    const skipped: string[] = []
    const entryName = exportEntryNamer()
    const storageOf = storageFor(storage)
    for await (const file of exportedFiles(account.id, snapshotAt)) {
      if (abort.signal.aborted) return
      const { id, storageTarget, folderId, tags, ...fields } = file
      const name = entryName(file)
      progress.current = name
      let opened: Readable | null = null
      try {
        opened = await openFile(
          await storageOf(storageTarget),
          file.path,
          abort.signal
        )
      } catch (error) {
        if (abort.signal.aborted) return
        // Storage that is down or refusing fails the run, which is tried
        // again, rather than finishing an export with every file skipped.
        if (!missing(error)) {
          logger.warn('Storage failed reading a file for a data export', {
            fileId: id,
            error:
              (error as { code?: unknown })?.code ??
              (error instanceof Error ? error.name : 'unknown'),
          })
          throw error
        }
        // Deleted since this page was read: it's gone, not missing, and
        // not counted among the files the export holds.
        if (!(await stillExists(id))) continue
        logger.warn('Skipping a file storage could not open', {
          fileId: id,
          // A code such as ENOENT or NoSuchKey, never a message with a path.
          error:
            (error as { code?: unknown })?.code ??
            (error instanceof Error ? error.name : 'unknown'),
        })
        skipped.push(name)
        progress.skipped++
      }
      if (abort.signal.aborted) {
        opened?.destroy()
        return
      }
      if (opened) {
        opened.on('data', (chunk: Buffer) => {
          progress.bytesDone += chunk.length
        })
        await write(opened, {
          name,
          date: new Date(file.uploadedAt),
          store: !COMPRESSIBLE.test(file.mimeType),
        })
        if (abort.signal.aborted) return
      }
      // A skipped file keeps its record, with no entry to point to.
      await spool.add({
        ...fields,
        entry: opened ? name : null,
        folder: folderId ? folderPath(folderId) : null,
        tags: tags.map(({ tag }) => tag.name),
      })
      progress.filesDone++
    }
    if (abort.signal.aborted) return
    progress.current = null
    progress.stage = 'finishing'
    await spool.close()
    if (abort.signal.aborted) return
    await write(Readable.from(accountJson(account, spool)), {
      name: 'user-data.json',
    })
    if (abort.signal.aborted) return
    if (skipped.length)
      archive.append(`${SKIPPED_NOTE}${skipped.join('\n')}\n`, {
        name: 'skipped-files.txt',
      })
    // An aborted archive never settles finalize(); stop waiting on it then,
    // so the spool is still removed.
    await new Promise<void>((resolve, reject) => {
      if (abort.signal.aborted) return resolve()
      archive.finalize().then(() => {
        if (!abort.signal.aborted) complete = true
        resolve()
      }, reject)
      abort.signal.addEventListener('abort', () => resolve(), { once: true })
    })
  })()
    .catch((error) => {
      if (!abort.signal.aborted) settle(error as Error)
    })
    .finally(() => spool?.remove())

  return { archive, progress, complete: () => complete }
}
