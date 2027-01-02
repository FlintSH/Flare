import { createReadStream, createWriteStream, existsSync } from 'fs'
import {
  chmod,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  readFile,
  readdir,
  readlink,
  rename,
  rm,
  rmdir,
  stat,
  symlink,
  unlink,
  writeFile,
} from 'fs/promises'
import { randomUUID } from 'node:crypto'
import { uptime } from 'node:os'
import { Readable, Transform } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { dirname, join, resolve } from 'path'

import { loggers } from '@/lib/logger'
import { validateStoragePath } from '@/lib/security/paths'

import type {
  ListStorageObjectsOptions,
  ListStorageObjectsResult,
  ListedStorageObject,
  PartLayout,
  RandomAccessFile,
  RangeOptions,
  StorageObjectInfo,
  StorageProvider,
  StoredEdit,
} from '../types'
import { untilAborted } from '../unanswered'

// Stored files are found from the working directory at request time.
function workingPath(path: string): string {
  return join(process.cwd(), path)
}

/**
 * Unfinished uploads, one folder each, on the disk their file ends up on:
 * - `file`: the file itself, growing in place; `joined` once it is being finished
 * - `step`: the distance between two parts, as the text of a symbolic link
 * - `placed-N`: part N is in `file`, at the position and of the size it names;
 *   empty while the part arrives
 * - `cut-ID`: `file` is being cut shorter, because a part broke off in it
 * - `part-N`: part N, waiting as a file of its own
 */
const UNFINISHED_DIR = 'uploads/.parts'
/** Where earlier versions kept parts, every one as `part-N`. */
const EARLIER_UNFINISHED_DIR = 'tmp/local-multipart'

/**
 * Removes unfinished uploads that no session knows and nobody has written to
 * for `idleMs`. A new container starts without the sessions of the old one.
 */
export async function removeAbandonedParts(
  known: ReadonlySet<string>,
  idleMs: number
) {
  for (const root of [UNFINISHED_DIR, EARLIER_UNFINISHED_DIR]) {
    for (const id of await readdir(workingPath(root)).catch(() => [])) {
      if (known.has(id)) continue
      const dir = join(workingPath(root), id)
      const files = await readdir(dir).catch(() => [])
      const changed = await Promise.all(
        ['', ...files].map((name) =>
          lstat(join(dir, name)).then(
            ({ mtimeMs }) => mtimeMs,
            () => 0
          )
        )
      )
      if (Date.now() - Math.max(...changed) > idleMs)
        await rm(dir, { recursive: true, force: true })
    }
  }
}

export class LocalStorageProvider implements StorageProvider {
  readonly kind = 'local' as const
  readonly target = Object.freeze({ provider: 'local' as const })

  private getMultipartPartsDir(uploadId: string): string {
    if (!/^local-[A-Za-z0-9-]+$/.test(uploadId)) {
      throw new Error('Invalid upload ID')
    }
    // An upload that was in progress during the upgrade stays where it is.
    const earlier = join(workingPath(EARLIER_UNFINISHED_DIR), uploadId)
    return existsSync(earlier)
      ? earlier
      : join(workingPath(UNFINISHED_DIR), uploadId)
  }

  async initializeMultipartUpload(
    path: string,
    _mimeType: string
  ): Promise<string> {
    validateStoragePath(path)

    const uploadId = `local-${Date.now()}-${Math.random().toString(36).substring(2)}`

    const partsDir = this.getMultipartPartsDir(uploadId)
    await mkdir(partsDir, { recursive: true })
    await writeFile(join(partsDir, 'file'), '')

    return uploadId
  }

  async uploadPart(
    path: string,
    uploadId: string,
    partNumber: number,
    data: Buffer
  ): Promise<{ ETag: string }> {
    const { ETag } = await this.uploadPartStream(
      path,
      uploadId,
      partNumber,
      Readable.from([data]),
      data.length
    )
    return { ETag }
  }

  /**
   * Opens the unfinished file for a part that fits in it, or resolves to null.
   * Only one send of a part ever gets this, so a finished part is never
   * overwritten. Parts of any other size, and parts sent again, wait as files
   * of their own: that costs a copy, and nothing else.
   */
  private async openPlace(partsDir: string, part: number, layout: PartLayout) {
    const { length, partSize, totalSize } = layout
    const note = join(partsDir, 'step')
    // The first part to arrive decides, unless the client said. One under
    // 5 MiB, the least S3 takes, is probably the short last part: a proxy that
    // buffers requests passes it on first. The text of a symbolic link is
    // there as soon as the link is.
    if (!partSize && length >= 5 * 1024 * 1024)
      await symlink(String(length), note).catch(() => {})
    const step = partSize ?? Number(await readlink(note).catch(() => 0))
    const position = (part - 1) * step
    const end = position + length
    if (length === step ? end > totalSize : length > step || end !== totalSize)
      return null
    const claim = join(partsDir, `placed-${part}`)
    try {
      await writeFile(claim, '', { flag: 'wx' })
    } catch {
      return null
    }
    try {
      // Only looked for once the claim is there: see `freePlace`.
      const names = await readdir(partsDir)
      if (!names.some((name) => name.startsWith('cut-'))) {
        const handle = await open(join(partsDir, 'file'), 'r+')
        return { handle, position, claim, step }
      }
    } catch {
      /* The upload is being finished, or has ended. */
    }
    await this.freePlace(partsDir, claim, step, totalSize).catch(() => {})
    return null
  }

  /**
   * Gives up a claim, and frees what was written behind the last one left. This
   * can't take bytes from another part, in this process or another: a part
   * makes its claim before it looks for `cut-ID`, and this makes `cut-ID`
   * before it looks for claims. Of two at once, either the part sees the cut
   * and doesn't use its place, or the cut sees the claim and stays behind it.
   */
  private async freePlace(
    partsDir: string,
    claim: string,
    step: number,
    totalSize: number
  ) {
    const cut = join(partsDir, `cut-${randomUUID()}`)
    try {
      await rename(claim, cut)
    } catch {
      return unlink(claim)
    }
    try {
      const claimed = (await readdir(partsDir)).map((name) =>
        Number(/^placed-(\d+)$/.exec(name)?.[1] ?? 0)
      )
      const end = Math.min(Math.max(...claimed) * step, totalSize)
      const handle = await open(join(partsDir, 'file'), 'r+')
      await handle.truncate(end).finally(() => handle.close())
    } finally {
      await unlink(cut)
    }
  }

  async uploadPartStream(
    _path: string,
    uploadId: string,
    partNumber: number,
    stream: AsyncIterable<Uint8Array>,
    maxBytes: number,
    signal?: AbortSignal,
    layout?: PartLayout,
    replace: (install: () => Promise<void>) => Promise<void> = (install) =>
      install()
  ): Promise<{ ETag: string; size: number }> {
    const partsDir = this.getMultipartPartsDir(uploadId)
    await mkdir(partsDir, { recursive: true })

    const partPath = join(partsDir, `part-${partNumber}`)
    const tempPath = join(partsDir, `part-${partNumber}.${randomUUID()}.tmp`)
    const place = layout && (await this.openPlace(partsDir, partNumber, layout))
    const position = place?.position ?? 0
    let size = 0
    let held: Uint8Array[] = []
    let heldBytes = 0

    try {
      const handle = place?.handle ?? (await open(tempPath, 'wx'))
      try {
        const flush = async () => {
          const at = position + size - heldBytes
          const { bytesWritten } = await handle.writev(held, at)
          if (bytesWritten !== heldBytes) throw new Error('Short write')
          held = []
          heldBytes = 0
        }
        for await (const chunk of stream) {
          signal?.throwIfAborted()
          size += chunk.byteLength
          if (size > maxBytes) {
            const err = new Error('PART_SIZE_LIMIT')
            err.name = 'PartSizeLimitError'
            throw err
          }
          // A flush beyond the claimed range would overwrite the next part.
          if (layout && size > layout.length)
            throw new Error('The part arrived incomplete')
          held.push(chunk)
          heldBytes += chunk.byteLength
          // One system call takes at most 1,024 buffers.
          if (heldBytes >= 1024 * 1024 || held.length === 1024) await flush()
        }
        signal?.throwIfAborted()
        if (layout && size !== layout.length)
          throw new Error('The part arrived incomplete')
        if (heldBytes) await flush()
      } finally {
        await handle.close()
      }
      if (place) {
        await writeFile(place.claim, `${position} ${size}`)
        // A separate copy takes precedence until it is removed.
        const earlier = await lstat(partPath).catch(
          (error: NodeJS.ErrnoException) => {
            if (error.code !== 'ENOENT') throw error
          }
        )
        if (earlier) await replace(() => rm(partPath, { force: true }))
      } else await replace(() => rename(tempPath, partPath))
    } catch (error) {
      // Nothing writes to the place any more, so the part can be sent again.
      await (
        place
          ? this.freePlace(partsDir, place.claim, place.step, layout!.totalSize)
          : unlink(tempPath)
      ).catch(() => {})
      throw error
    }

    return {
      ETag: `"${uploadId}-${partNumber}-${size}"`,
      size,
    }
  }

  /** The parts that have arrived, and whether another may be changing `file`. */
  private async readParts(partsDir: string) {
    const parts = new Map<number, { size: number; position?: number }>()
    const names = await readdir(partsDir)
    // One that broke off may still be cut out of the file.
    let arriving = names.some((name) => name.startsWith('cut-'))
    await Promise.all(
      names.map(async (name) => {
        const [, kind, number] = /^(part|placed)-(\d+)$/.exec(name) ?? []
        if (!kind) return
        const file = join(partsDir, name)
        try {
          if (kind === 'part') {
            parts.set(Number(number), { size: (await stat(file)).size })
            return
          }
          const note = await readFile(file, 'utf8')
          if (!note) {
            arriving = true
            return
          }
          // The machine went down since, and its last writes may be lost.
          const { mtimeMs } = await stat(file)
          if (mtimeMs < Date.now() - uptime() * 1000) return
          // A part sent again since has its own file, and that one counts.
          if (parts.has(Number(number))) return
          const [position, size] = note.split(' ').map(Number)
          parts.set(Number(number), { size, position })
        } catch (error) {
          // A concurrent removal is harmless. A failed read could otherwise
          // make a superseded copy look like the last part received.
          if ((error as NodeJS.ErrnoException).code !== 'ENOENT') throw error
        }
      })
    )
    return { parts, arriving }
  }

  async listUploadedParts(
    _path: string,
    uploadId: string
  ): Promise<{ PartNumber: number; ETag: string; size: number }[]> {
    try {
      const { parts } = await this.readParts(
        this.getMultipartPartsDir(uploadId)
      )
      return [...parts]
        .map(([PartNumber, { size }]) => ({
          PartNumber,
          ETag: `"${uploadId}-${PartNumber}-${size}"`,
          size,
        }))
        .sort((a, b) => a.PartNumber - b.PartNumber)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }
  }

  async abortMultipartUpload(_path: string, uploadId: string): Promise<void> {
    await rm(this.getMultipartPartsDir(uploadId), {
      recursive: true,
      force: true,
    })
  }

  async getPresignedPartUploadUrl(
    path: string,
    uploadId: string,
    partNumber: number
  ): Promise<string> {
    return `local://${uploadId}/${partNumber}`
  }

  async completeMultipartUpload(
    path: string,
    uploadId: string,
    parts: { ETag: string; PartNumber: number }[]
  ): Promise<void> {
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    const dir = fullPath.substring(0, fullPath.lastIndexOf('/'))
    await mkdir(dir, { recursive: true })

    const partsDir = this.getMultipartPartsDir(uploadId)
    // Another process may have joined and published this upload meanwhile. A
    // link never replaces a file, unlike a rename.
    const moveIntoPlace = async (from: string) => {
      try {
        await link(from, fullPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code === 'EEXIST') throw error
        // Some volumes have no hard links.
        return rename(from, fullPath)
      }
      await unlink(from)
    }

    // From here on a part finds no file to write into, and waits as its own.
    // An earlier attempt may have come this far.
    const joined = join(partsDir, 'joined')
    await rename(join(partsDir, 'file'), joined).catch(
      (error: NodeJS.ErrnoException) => {
        if (error.code !== 'ENOENT') throw error
      }
    )
    const stored = await this.readParts(partsDir)
    let end = 0
    const ordered = [...parts]
      .sort((a, b) => a.PartNumber - b.PartNumber)
      .map(({ PartNumber }) => {
        const part = stored.parts.get(PartNumber)
        if (!part) throw new Error(`Part ${PartNumber} has not arrived`)
        const start = part.position ?? 0
        const from = {
          path: part.position === undefined ? `part-${PartNumber}` : 'joined',
          range: { start, end: start + part.size - 1 },
        }
        stored.parts.delete(PartNumber)
        end += part.size
        return { ...part, from, offset: end - part.size }
      })
    const copy = ({ from }: (typeof ordered)[number]) =>
      from.range.end < from.range.start
        ? []
        : createReadStream(join(partsDir, from.path), from.range)

    // Usually every part is in its place, and the file only has to move.
    const inPlace =
      !stored.arriving &&
      ordered.every((part) => (part.position ?? part.offset) === part.offset) &&
      [...stored.parts.values()].every((part) => part.position === undefined)
    let moved = false
    if (inPlace) {
      const waiting = ordered.filter((part) => part.position === undefined)
      const handle = await open(
        joined,
        waiting.length === ordered.length ? 'a' : 'r+'
      )
      await handle.truncate(end).finally(() => handle.close())
      for (const part of waiting)
        await pipeline(
          copy(part),
          createWriteStream(joined, { flags: 'r+', start: part.offset })
        )
      try {
        await moveIntoPlace(joined)
        moved = true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      }
    }

    if (!moved) {
      const tempTarget = `${fullPath}.${randomUUID()}.tmp`
      try {
        await pipeline(async function* () {
          for (const part of ordered) yield* copy(part)
        }, createWriteStream(tempTarget))
        await moveIntoPlace(tempTarget)
      } catch (error) {
        await unlink(tempTarget).catch(() => {})
        throw error
      }
    }

    await rm(partsDir, { recursive: true, force: true })
  }

  async uploadStream(
    stream: Readable,
    path: string,
    _mimeType: string,
    signal?: AbortSignal
  ): Promise<{ size: number }> {
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    const dir = fullPath.substring(0, fullPath.lastIndexOf('/'))
    // Data exports hold a whole account: only Flare's own user may read them.
    const exported = validPath.startsWith('uploads/.exports/')
    signal?.throwIfAborted()
    // A cancel stops waiting on a volume that doesn't answer.
    await untilAborted(mkdir(dir, { recursive: true }), signal)
    // The ZIP itself is private either way; a folder Flare doesn't own
    // can't be tightened, but it mustn't stop the export.
    if (exported)
      await untilAborted(
        chmod(dir, 0o700).catch((error: NodeJS.ErrnoException) =>
          loggers.storage.warn(
            'Could not make the data exports folder private',
            { code: error.code }
          )
        ),
        signal
      )

    signal?.throwIfAborted()
    let size = 0
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        size += chunk.length
        callback(null, chunk)
      },
    })

    const written = pipeline(
      stream,
      counter,
      createWriteStream(fullPath, exported ? { mode: 0o600 } : undefined),
      { signal }
    )
    // A write the volume never answers holds the pipeline even after an
    // abort. An export stops waiting on it, so its worker is free again;
    // other writes wait, so a late open can't outlive cleanup.
    await (exported ? untilAborted(written, signal) : written)

    return { size }
  }

  async uploadFile(
    file: Buffer,
    path: string,
    _mimeType: string
  ): Promise<void> {
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    const dir = fullPath.substring(0, fullPath.lastIndexOf('/'))
    await mkdir(dir, { recursive: true })
    await writeFile(fullPath, file)
  }

  async overwrite(
    path: string,
    { edits }: { edits: StoredEdit[] },
    signal?: AbortSignal
  ): Promise<void> {
    const file = await open(workingPath(validateStoragePath(path)), 'r+')
    try {
      for (const { at, bytes } of edits) {
        // A full disk can take part of it and say nothing.
        for (let done = 0; done < bytes.length;) {
          signal?.throwIfAborted()
          const { bytesWritten } = await file.write(
            bytes,
            done,
            bytes.length - done,
            at + done
          )
          if (!bytesWritten) throw new Error('The disk took no more bytes')
          done += bytesWritten
        }
      }
    } finally {
      await file.close()
    }
  }

  async deleteFile(path: string, signal?: AbortSignal): Promise<void> {
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    signal?.throwIfAborted()
    await unlink(fullPath)
    // An upload's own folder goes with it. Folders that uploads share stay:
    // one could be about to write there.
    if (/^uploads\/[^/]+\/[\da-f-]{36}\/[^/]+$/.test(validPath))
      await rmdir(dirname(fullPath)).catch(() => {})
  }

  async getFileStream(
    path: string,
    range?: RangeOptions,
    signal?: AbortSignal
  ): Promise<Readable> {
    signal?.throwIfAborted()
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    return createReadStream(fullPath, { ...range, signal })
  }

  localPath(path: string): string {
    return workingPath(validateStoragePath(path))
  }

  async openRandomAccess(path: string): Promise<RandomAccessFile> {
    const validPath = validateStoragePath(path)
    const handle = await open(workingPath(validPath), 'r')
    try {
      const { size } = await handle.stat()
      return {
        size,
        async read(position, length) {
          const buffer = Buffer.alloc(length)
          let offset = 0
          while (offset < length) {
            const { bytesRead } = await handle.read(
              buffer,
              offset,
              length - offset,
              position + offset
            )
            if (!bytesRead) break
            offset += bytesRead
          }
          return buffer.subarray(0, offset)
        },
        close: () => handle.close(),
      }
    } catch (error) {
      await handle.close()
      throw error
    }
  }

  async getPublicUrl(
    _path: string,
    _contentType?: string
  ): Promise<string | null> {
    return null
  }

  async getDownloadUrl(
    _path: string,
    _filename?: string,
    _contentType?: string
  ): Promise<string | null> {
    return null
  }

  async getFileSize(path: string, signal?: AbortSignal): Promise<number> {
    signal?.throwIfAborted()
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    const stats = await untilAborted(stat(fullPath), signal)
    return stats.size
  }

  async getObjectInfo(
    path: string,
    signal?: AbortSignal
  ): Promise<StorageObjectInfo | null> {
    signal?.throwIfAborted()
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    try {
      const info = await untilAborted(lstat(fullPath), signal)
      if (info.isSymbolicLink()) {
        return { size: info.size, modifiedAt: info.mtime, isSymlink: true }
      }
      if (!info.isFile()) return null
      return { size: info.size, modifiedAt: info.mtime, isSymlink: false }
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return null
      throw error
    }
  }

  async listObjects(
    options: ListStorageObjectsOptions = {}
  ): Promise<ListStorageObjectsResult> {
    const maxObjects = options.maxObjects ?? 50_000
    const timeout = AbortSignal.timeout(
      Math.max(1, options.deadlineMs ?? 25_000)
    )
    const signal = options.signal
      ? AbortSignal.any([options.signal, timeout])
      : timeout
    const objects: ListedStorageObject[] = []
    let truncated = false
    let skippedSymlinks = 0

    const stack = [{ dir: workingPath('uploads'), prefix: 'uploads' }]

    try {
      while (stack.length > 0 && !truncated) {
        signal.throwIfAborted()
        const current = stack.pop()!
        let handle: Awaited<ReturnType<typeof opendir>>
        try {
          handle = await untilAborted(opendir(current.dir), signal)
        } catch (error) {
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ENOENT' || code === 'ENOTDIR') continue
          throw error
        }
        try {
          for (;;) {
            if (objects.length >= maxObjects) {
              truncated = true
              break
            }
            const entry = await untilAborted(handle.read(), signal)
            if (!entry) break
            const relPath = `${current.prefix}/${entry.name}`
            if (
              relPath === UNFINISHED_DIR ||
              relPath === 'uploads/.models' ||
              relPath === 'uploads/.flare-health'
            ) {
              continue
            }
            const fullPath = join(current.dir, entry.name)
            let info: Awaited<ReturnType<typeof lstat>>
            try {
              info = await untilAborted(lstat(fullPath), signal)
            } catch (error) {
              if ((error as NodeJS.ErrnoException).code === 'ENOENT') continue
              throw error
            }
            if (info.isSymbolicLink()) {
              skippedSymlinks++
              continue
            }
            if (info.isDirectory()) {
              stack.push({ dir: fullPath, prefix: relPath })
              continue
            }
            if (!info.isFile()) continue
            let validPath: string
            try {
              validPath = validateStoragePath(relPath)
            } catch {
              continue
            }
            objects.push({
              path: validPath,
              size: info.size,
              modifiedAt: info.mtime,
            })
          }
        } finally {
          await untilAborted(handle.close(), signal).catch(() => {})
        }
      }
    } catch (error) {
      // Out of time: report what was found so far.
      if (!timeout.aborted || options.signal?.aborted) throw error
      truncated = true
    }

    return {
      objects,
      truncated,
      skippedSymlinks,
      unrecognizedPrefixes: [],
    }
  }

  async pruneEmptyDirectories(path: string): Promise<void> {
    const validPath = validateStoragePath(path)
    const uploadsRoot = resolve(workingPath('uploads'))
    const protectedDirs = new Set([
      uploadsRoot,
      resolve(uploadsRoot, 'avatars'),
      resolve(uploadsRoot, 'favicons'),
      resolve(uploadsRoot, '.exports'),
      resolve(uploadsRoot, '.models'),
      resolve(uploadsRoot, '.flare-health'),
    ])
    let current = dirname(resolve(workingPath(validPath)))
    while (current.startsWith(uploadsRoot) && !protectedDirs.has(current)) {
      try {
        await rmdir(current)
      } catch (error) {
        // `deleteFile` may have removed the upload's own folder.
        if ((error as NodeJS.ErrnoException).code !== 'ENOENT') break
      }
      current = dirname(current)
    }
  }
}
