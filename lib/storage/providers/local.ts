import { createReadStream, createWriteStream } from 'fs'
import { mkdir, open, rm, stat, unlink, writeFile } from 'fs/promises'
import { Transform } from 'node:stream'
import type { Readable } from 'node:stream'
import { pipeline } from 'node:stream/promises'
import { join } from 'path'

import { validateStoragePath } from '@/lib/security/paths'

import type { RandomAccessFile, RangeOptions, StorageProvider } from '../types'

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
    await writeFile(partPath, data)

    return { ETag: `"${uploadId}-${partNumber}-${data.length}"` }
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

    const writeStream = createWriteStream(fullPath)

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
    } catch (error) {
      writeStream.destroy()
      throw error
    } finally {
      await rm(partsDir, { recursive: true, force: true })
    }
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
    await mkdir(dir, { recursive: true })

    let size = 0
    const counter = new Transform({
      transform(chunk, _encoding, callback) {
        size += chunk.length
        callback(null, chunk)
      },
    })

    await pipeline(stream, counter, createWriteStream(fullPath), { signal })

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

  async deleteFile(path: string): Promise<void> {
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    await unlink(fullPath)
  }

  async getFileStream(
    path: string,
    range?: RangeOptions,
    signal?: AbortSignal
  ): Promise<Readable> {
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

  async getFileSize(path: string): Promise<number> {
    const validPath = validateStoragePath(path)
    const fullPath = workingPath(validPath)
    const stats = await stat(fullPath)
    return stats.size
  }
}
