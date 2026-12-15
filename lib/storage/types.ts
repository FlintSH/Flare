import type { Readable } from 'node:stream'

import type { StorageTarget } from './targets'

export interface RangeOptions {
  start?: number
  end?: number
}

/** Positional reads from one stored object, for archive indexes. */
export interface RandomAccessFile {
  readonly size: number
  read(position: number, length: number): Promise<Buffer>
  close(): Promise<void>
}

export interface StorageProvider {
  // Discriminates the backend without resorting to `instanceof` checks.
  readonly kind: 'local' | 's3'
  /** Immutable, nonsecret identity of the backend this instance actually uses. */
  readonly target: Readonly<StorageTarget>
  uploadFile(file: Buffer, path: string, mimeType: string): Promise<void>
  /**
   * `sizeHint` is roughly how many bytes the stream will carry, when that is
   * known, so S3 can choose parts large enough for its 10,000-part limit.
   */
  uploadStream(
    stream: Readable,
    path: string,
    mimeType: string,
    signal?: AbortSignal,
    sizeHint?: number
  ): Promise<{ size: number }>
  /** `signal` asks the provider to stop; a local delete can only check it first. */
  deleteFile(path: string, signal?: AbortSignal): Promise<void>
  getFileStream(
    path: string,
    range?: RangeOptions,
    signal?: AbortSignal
  ): Promise<Readable>
  /**
   * Optional cheap positional reads. Providers without it serve archive reads
   * through ranged {@link getFileStream} requests instead.
   */
  openRandomAccess?(path: string): Promise<RandomAccessFile>
  /**
   * Where a stored object sits on this machine's disk, for tools that read
   * files by name. Only local storage has one.
   */
  localPath?(path: string): string
  getFileSize(path: string, signal?: AbortSignal): Promise<number>
  initializeMultipartUpload(path: string, mimeType: string): Promise<string>
  getPresignedPartUploadUrl(
    path: string,
    uploadId: string,
    partNumber: number
  ): Promise<string>
  uploadPart(
    path: string,
    uploadId: string,
    partNumber: number,
    data: Buffer
  ): Promise<{ ETag: string }>
  /**
   * Optional zero-buffer streaming part upload (implemented by local storage)
   * so large parts never accumulate in application RAM. Throws when the stream
   * exceeds `maxBytes`.
   */
  uploadPartStream?(
    path: string,
    uploadId: string,
    partNumber: number,
    stream: Readable,
    maxBytes: number,
    signal?: AbortSignal
  ): Promise<{ ETag: string; size: number }>
  /**
   * Optional listing of already uploaded parts for a multipart upload, used to
   * resume interrupted transfers after a pause or reload.
   */
  listUploadedParts?(
    path: string,
    uploadId: string
  ): Promise<{ PartNumber: number; ETag: string; size: number }[]>
  completeMultipartUpload(
    path: string,
    uploadId: string,
    parts: { ETag: string; PartNumber: number }[]
  ): Promise<void>
  /** Forgets an unfinished multipart upload and the parts sent so far. */
  abortMultipartUpload(path: string, uploadId: string): Promise<void>
  /**
   * Returns a URL a client can be redirected to in order to fetch the object
   * directly from the backend (e.g. an S3 presigned/public URL), or `null` when
   * the backend has no such URL and the caller must stream the bytes itself
   * (e.g. local filesystem). `contentType` is the type to send the bytes
   * under, where the backend can be told: the type Flare recorded for the
   * file, which can differ from the one the object was stored with.
   */
  getPublicUrl(path: string, contentType?: string): Promise<string | null>
  /**
   * Like {@link getPublicUrl} but for forced downloads (attachment). Returns a
   * URL to redirect to, or `null` when the caller must stream the bytes with
   * attachment headers itself.
   */
  getDownloadUrl(
    path: string,
    filename?: string,
    contentType?: string,
    /** How long a signed URL works, in seconds; six hours when not given. */
    expiresIn?: number,
    /** When `expiresIn` counts from; now when not given. */
    signedAt?: Date
  ): Promise<string | null>
  /** Close idle pooled connections after this provider is replaced. */
  retire?(): void
}

export interface S3Config {
  bucket: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  endpoint?: string
  forcePathStyle?: boolean
}
