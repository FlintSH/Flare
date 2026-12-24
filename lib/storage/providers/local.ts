import { createReadStream, createWriteStream } from 'fs'
import {
  chmod,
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
import { Readable, Transform } from 'node:stream'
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
import { untilAborted } from '../unanswered'

// Stored files are found from the working directory at request time.
function workingPath(path: string): string {
  return join(process.cwd(), path)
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
    const partPaths = [...parts]
      .sort((a, b) => a.PartNumber - b.PartNumber)
      .map(({ PartNumber }) => join(partsDir, `part-${PartNumber}`))

    // A single part moves straight into place, unless it is on another
    // file system.
    let moved = false
    if (partPaths.length === 1) {
      try {
        await moveIntoPlace(partPaths[0])
        moved = true
      } catch (error) {
        if ((error as NodeJS.ErrnoException).code !== 'EXDEV') throw error
      }
    }

    if (!moved) {
      const tempTarget = `${fullPath}.${randomUUID()}.tmp`
      try {
        await pipeline(async function* () {
          for (const path of partPaths) yield* createReadStream(path)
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
