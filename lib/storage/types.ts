import type { Readable } from 'node:stream'

import type { StorageTarget } from './targets'

export interface ListedStorageObject {
  /** Canonical Flare storage path starting with `uploads/`. */
  path: string
  size: number
  modifiedAt: Date
}

/** What one top-level prefix holds, such as `avatars/`. */
export interface PrefixSummary {
  prefix: string
  count: number
  bytes: number
}

export interface ListStorageObjectsOptions {
  /** Maximum objects to collect before marking the listing truncated. */
  maxObjects?: number
  /** Maximum wall-clock milliseconds before stopping and marking truncated. */
  deadlineMs?: number
  /** Known user `urlId` prefixes for distinguishing Flare keys in shared buckets. */
  knownUrlIds?: ReadonlySet<string>
  signal?: AbortSignal
}

export interface ListStorageObjectsResult {
  objects: ListedStorageObject[]
  truncated: boolean
  skippedSymlinks: number
  unrecognizedPrefixes: PrefixSummary[]
}

export interface IncompleteMultipartUpload {
  /** Canonical Flare storage path starting with `uploads/`. */
  path: string
  uploadId: string
  initiatedAt: Date
}

export interface ListIncompleteMultipartOptions {
  maxUploads?: number
  deadlineMs?: number
  /** Known user `urlId` prefixes for filtering shared S3 buckets to Flare keys. */
  knownUrlIds?: ReadonlySet<string>
  /** Only return uploads initiated at or before this timestamp (skipped uploads do not count toward `maxUploads`). */
  olderThan?: Date
  /** Active upload IDs to skip before counting toward `maxUploads`. */
  excludeUploadIds?: ReadonlySet<string>
  signal?: AbortSignal
}

export interface ListIncompleteMultipartResult {
  supported: boolean
  uploads: IncompleteMultipartUpload[]
  truncated: boolean
}

export interface StorageObjectInfo {
  size: number
  modifiedAt: Date
  isSymlink?: boolean
}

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

/** A stored object being read, with what the same answer said about it. */
export interface OpenedObject {
  body: Readable
  /** Bytes in the whole object. */
  size: number
  /** The part `body` carries. */
  start: number
  length: number
}

/** New bytes for a place in a stored object, as many as were there. */
export interface StoredEdit {
  at: number
  bytes: Buffer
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
   * `head` is the first `TYPE_CHECK_BYTES` stored, from storage that would
   * need a request to read them back.
   */
  uploadStream(
    stream: Readable,
    path: string,
    mimeType: string,
    signal?: AbortSignal,
    sizeHint?: number
  ): Promise<{ size: number; head?: Buffer }>
  /** Changes some of an object's bytes. It keeps its size. */
  overwrite(
    path: string,
    change: { mimeType: string; size: number; edits: StoredEdit[] },
    signal?: AbortSignal
  ): Promise<void>
  /** `signal` asks the provider to stop; a local delete can only check it first. */
  deleteFile(path: string, signal?: AbortSignal): Promise<void>
  getFileStream(
    path: string,
    range?: RangeOptions,
    signal?: AbortSignal
  ): Promise<Readable>
  /**
   * {@link getFileStream} that also tells the object's size, for storage that
   * needs a request for each. Null when storage doesn't state it, or has no
   * byte in the range.
   */
  openObject?(
    path: string,
    range?: RangeOptions,
    signal?: AbortSignal
  ): Promise<OpenedObject | null>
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
   * exceeds `maxBytes`, or ends before `layout.length`. After the stream
   * closes, `replace` serializes switching between copies of the same part.
   */
  uploadPartStream?(
    path: string,
    uploadId: string,
    partNumber: number,
    stream: AsyncIterable<Uint8Array>,
    maxBytes: number,
    signal?: AbortSignal,
    layout?: PartLayout,
    replace?: (install: () => Promise<void>) => Promise<void>
  ): Promise<{ ETag: string; size: number }>
  /**
   * Lists the parts a multipart upload already has, so a transfer can resume
   * after a pause or reload.
   */
  listUploadedParts(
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
    expiresIn?: number
  ): Promise<string | null>
  /** Close idle pooled connections after this provider is replaced. */
  retire?(): void
  /** Bounded listing of Flare-managed objects for maintenance scans. */
  listObjects(
    options?: ListStorageObjectsOptions
  ): Promise<ListStorageObjectsResult>
  /** Live metadata probe for re-verifying an object before deletion. */
  getObjectInfo(
    path: string,
    signal?: AbortSignal
  ): Promise<StorageObjectInfo | null>
  /** Lists incomplete multipart uploads (S3); returns `supported: false` when unavailable. */
  listIncompleteMultipartUploads?(
    options?: ListIncompleteMultipartOptions
  ): Promise<ListIncompleteMultipartResult>
  /** Removes now-empty parent directories inside `uploads/` after local deletion. */
  pruneEmptyDirectories?(path: string): Promise<void>
}

/** What storage needs to know to put a part straight into its place in the file. */
export interface PartLayout {
  /** The part's own size, as its request declares it. */
  length: number
  /** The distance between two parts, when the client named one. */
  partSize?: number
  totalSize: number
}

export interface S3Config {
  bucket: string
  region: string
  accessKeyId: string
  secretAccessKey: string
  endpoint?: string
  forcePathStyle?: boolean
}
