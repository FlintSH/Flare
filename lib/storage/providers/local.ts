import { createReadStream, createWriteStream } from 'fs'
import {
  chmod,
  copyFile,
  link,
  lstat,
  mkdir,
  open,
  opendir,
  readdir,
  rename,
  rm,
  rmdir,
  stat,
  unlink,
  writeFile,
} from 'fs/promises'
import { randomUUID } from 'node:crypto'
import { Transform } from 'node:stream'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { dirname, join, resolve } from 'path'

import { loggers } from '@/lib/logger'
import { validateStoragePath } from '@/lib/security/paths'

import type {
  ListStorageObjectsOptions,
  ListStorageObjectsResult,
  ListedStorageObject,
  RandomAccessFile,
  RangeOptions,
  StorageObjectInfo,
  StorageProvider,
} from '../types'
import { ensureLocalCallsAnswered, untilAborted } from '../unanswered'

// Stored files are found from the working directory at request time. The
// comment stops Turbopack from tracing the whole checkout, uploads included,
// into the standalone build because it can't tell which files these are.
function workingPath(path: string): string {
  return join(/* turbopackIgnore: true */ process.cwd(), path)
}

export class LocalStorageProvider implements StorageProvider {
  readonly kind = 'local' as const
  readonly target = Object.freeze({ provider: 'local' as const })

  private getMultipartPartsDir(uploadId: string): string {
    if (!/^local-[A-Za-z0-9-]+$/.test(uploadId)) {
      throw new Error('Invalid upload ID')
    }
    return join(process.cwd(), 'tmp', 'local-multipart', uploadId)
  }

  async initializeMultipartUpload(
    path: string,
    _mimeType: string
  ): Promise<string> {
    validateStoragePath(path)

    const uploadId = `local-${Date.now()}-${Math.random().toString(36).substring(2)}`

    await mkdir(this.getMultipartPartsDir(uploadId), { recursive: true })

    return uploadId
  }

  async uploadPart(
    _path: string,
    uploadId: string,
    partNumber: number,
    data: Buffer
  ): Promise<{ ETag: string }> {
    const partsDir = this.getMultipartPartsDir(uploadId)
    await mkdir(partsDir, { recursive: true })

    const partPath = join(partsDir, `part-${partNumber}`)
    const tempPath = join(partsDir, `part-${partNumber}.${randomUUID()}.tmp`)
    try {
      await writeFile(tempPath, data)
      await rename(tempPath, partPath)
    } catch (error) {
      await unlink(tempPath).catch(() => {})
      throw error
    }

    return { ETag: `"${uploadId}-${partNumber}-${data.length}"` }
  }

  async uploadPartStream(
    _path: string,
    uploadId: string,
    partNumber: number,
    stream: Readable,
    maxBytes: number,
    signal?: AbortSignal
  ): Promise<{ ETag: string; size: number }> {
    const partsDir = this.getMultipartPartsDir(uploadId)
    await mkdir(partsDir, { recursive: true })

    const partPath = join(partsDir, `part-${partNumber}`)
    const tempPath = join(partsDir, `part-${partNumber}.${randomUUID()}.tmp`)
    let size = 0
    const limiter = new Transform({
      transform(chunk: Buffer, _encoding, callback) {
        size += chunk.length
        if (size > maxBytes) {
          const err = new Error('PART_SIZE_LIMIT')
          err.name = 'PartSizeLimitError'
          callback(err)
          return
        }
        callback(null, chunk)
      },
    })

    try {
      await pipeline(stream, limiter, createWriteStream(tempPath), { signal })
      await rename(tempPath, partPath)
    } catch (error) {
      await unlink(tempPath).catch(() => {})
      throw error
    }

    return {
      ETag: `"${uploadId}-${partNumber}-${size}"`,
      size,
    }
  }

  async listUploadedParts(
    _path: string,
    uploadId: string
  ): Promise<{ PartNumber: number; ETag: string; size: number }[]> {
    const partsDir = this.getMultipartPartsDir(uploadId)
    let entries: string[]
    try {
      entries = await readdir(partsDir)
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []
      throw error
    }

    const parts: { PartNumber: number; ETag: string; size: number }[] = []
    for (const name of entries) {
      const match = /^part-(\d+)$/.exec(name)
      if (!match) continue
      const partNumber = Number(match[1])
      if (!Number.isInteger(partNumber) || partNumber < 1) continue
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- statting verified local part files in order
        const info = await stat(join(partsDir, name))
        parts.push({
          PartNumber: partNumber,
          ETag: `"${uploadId}-${partNumber}-${info.size}"`,
          size: info.size,
        })
      } catch {
        /* A part removed concurrently is simply omitted. */
      }
    }
    return parts.sort((a, b) => a.PartNumber - b.PartNumber)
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
    const orderedParts = [...parts].sort((a, b) => a.PartNumber - b.PartNumber)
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

    // Fast O(1) path for a single-part upload: move the part directly into place.
    if (orderedParts.length === 1) {
      const partPath = join(partsDir, `part-${orderedParts[0].PartNumber}`)
      try {
        await moveIntoPlace(partPath)
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
        const tempTarget = `${fullPath}.${randomUUID()}.tmp`
        try {
          await copyFile(partPath, tempTarget)
          await moveIntoPlace(tempTarget)
        } catch (copyError) {
          await unlink(tempTarget).catch(() => {})
          throw copyError
        }
      }
      await rm(partsDir, { recursive: true, force: true })
      return
    }

    const tempTarget = `${fullPath}.${randomUUID()}.tmp`
    const writeStream = createWriteStream(tempTarget)

    try {
      await new Promise<void>((resolveAll, rejectAll) => {
        writeStream.on('error', rejectAll)
        ;(async () => {
          for (const part of orderedParts) {
            const partPath = join(partsDir, `part-${part.PartNumber}`)
            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- parts must be appended to the file in order
            await new Promise<void>((resolve, reject) => {
              const readStream = createReadStream(partPath)
              readStream.on('error', reject)
              readStream.on('end', resolve)
              readStream.pipe(writeStream, { end: false })
            })
          }

          await new Promise<void>((resolve, reject) => {
            writeStream.end((error: Error | null | undefined) => {
              if (error) reject(error)
              else resolve()
            })
          })

          resolveAll()
        })().catch(rejectAll)
      })
      await moveIntoPlace(tempTarget)
    } catch (error) {
      writeStream.destroy()
      await unlink(tempTarget).catch(() => {})
      throw error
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
    // A call given up on that never returns means the volume isn't
    // answering: another export would only tie up another thread, so it
    // fails and is tried again later.
    if (exported) await ensureLocalCallsAnswered(signal)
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
    // abort. An export stops waiting on it, since its ZIP is deleted again a
    // day later; other writes wait, so a late open can't outlive cleanup.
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

  async deleteFile(path: string, signal?: AbortSignal): Promise<void> {
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    signal?.throwIfAborted()
    await unlink(fullPath)
  }

  async getFileStream(
    path: string,
    range?: RangeOptions,
    signal?: AbortSignal
  ): Promise<Readable> {
    signal?.throwIfAborted()
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    const options: { start?: number; end?: number } = {}
    if (range) {
      if (typeof range.start !== 'undefined') options.start = range.start
      if (typeof range.end !== 'undefined') options.end = range.end
    }
    return createReadStream(fullPath, { ...options, signal })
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
    const deadlineMs = Math.max(1, options.deadlineMs ?? 25_000)
    const deadline = Date.now() + deadlineMs
    const signal = options.signal
    const timeoutSignal = AbortSignal.timeout(deadlineMs)
    const effectiveSignal = signal
      ? AbortSignal.any([signal, timeoutSignal])
      : timeoutSignal
    const uploadsRoot = workingPath('uploads')
    const objects: ListedStorageObject[] = []
    let truncated = false
    let skippedSymlinks = 0
    let inspected = 0

    const stack: { dir: string; prefix: string }[] = [
      { dir: uploadsRoot, prefix: 'uploads' },
    ]

    try {
      while (stack.length > 0) {
        signal?.throwIfAborted()
        if (
          timeoutSignal.aborted ||
          Date.now() >= deadline ||
          objects.length >= maxObjects
        ) {
          truncated = true
          break
        }
        const current = stack.pop()!
        if (inspected % 250 === 0) {
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- periodic hung-volume guard during depth-first walk
          await ensureLocalCallsAnswered(effectiveSignal)
        }
        let handle: Awaited<ReturnType<typeof opendir>>
        try {
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- bounded depth-first walk of uploads/
          handle = await untilAborted(opendir(current.dir), effectiveSignal)
        } catch (error) {
          if (timeoutSignal.aborted && !signal?.aborted) {
            truncated = true
            break
          }
          const code = (error as NodeJS.ErrnoException).code
          if (code === 'ENOENT' || code === 'ENOTDIR') continue
          throw error
        }
        try {
          for (;;) {
            signal?.throwIfAborted()
            if (
              timeoutSignal.aborted ||
              Date.now() >= deadline ||
              objects.length >= maxObjects
            ) {
              truncated = true
              break
            }
            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- sequential directory stream read bounded by effectiveSignal
            const entry = await untilAborted(handle.read(), effectiveSignal)
            if (!entry) break
            inspected++
            if (inspected % 250 === 0) {
              await ensureLocalCallsAnswered(effectiveSignal)
            }
            const relPath = `${current.prefix}/${entry.name}`
            if (
              relPath === 'uploads/.models' ||
              relPath.startsWith('uploads/.models/') ||
              relPath === 'uploads/.flare-health' ||
              relPath.startsWith('uploads/.flare-health/')
            ) {
              continue
            }
            const fullPath = join(current.dir, entry.name)
            let info: Awaited<ReturnType<typeof lstat>>
            try {
              info = await untilAborted(lstat(fullPath), effectiveSignal)
            } catch (error) {
              if (timeoutSignal.aborted && !signal?.aborted) {
                truncated = true
                break
              }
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
          if (effectiveSignal.aborted) {
            void handle.close().catch(() => {})
          } else {
            await untilAborted(handle.close(), effectiveSignal).catch(() => {})
          }
        }
      }
    } catch (error) {
      if (timeoutSignal.aborted && !signal?.aborted) {
        truncated = true
      } else {
        throw error
      }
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
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- walks up parent directories one level at a time
        await rmdir(current)
      } catch (error) {
        const code = (error as NodeJS.ErrnoException).code
        if (code === 'ENOTEMPTY' || code === 'EEXIST' || code === 'ENOENT') {
          break
        }
        break
      }
      const parent = dirname(current)
      if (parent === current) break
      current = parent
    }
  }
}
