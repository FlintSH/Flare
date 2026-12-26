import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import type { Readable } from 'node:stream'

import { setAuditOutcome, setAuditTarget } from '@/lib/audit'
import { getAccessSession } from '@/lib/auth'
import { type DirectQuery, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { parseByteRange } from '@/lib/http/byte-range'
import {
  acceptsEncoding,
  gzipBytes,
  worthCompressing,
} from '@/lib/http/compression'
import { readJson } from '@/lib/http/request'
import { loggers } from '@/lib/logger'
import { getRequestHeaders } from '@/lib/runtime/request-scope'
import { clientNetwork } from '@/lib/security/client-ip'
import { getStorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'
import type { StorageProvider } from '@/lib/storage/types'

import {
  type FileAccessDenied,
  type FileAccessInfo,
  checkFileAccess,
  retryAfterMinutes,
} from './access'
import { contentDisposition } from './content-disposition'
import { fileKind, isTextKind } from './file-kind'
import {
  type LocalFileBody,
  type SizedBodyReservation,
  localFileBody,
  readSizedBody,
  reserveSizedBody,
  sendsStreamsWithoutLength,
} from './sized-body'
import {
  FILE_STREAM_LIMITS,
  acquireFileStreamSlot,
  busyStreamResponse,
  fileRequester,
  openGuardedStreamResponse,
  openOrRelease,
  prepareSignal,
} from './stream-guard'

const logger = loggers.files

export type FileLocator =
  | { id: string }
  /** A public file directly inside the folder shared with this token. */
  | { id: string; sharedFolder: string }
  /** A stored `urlPath`, as `/api/files/{urlPath}` names it. */
  | { urlPath: string }
  /** A share link `/{userUrlId}/{filename}`, also under the owner's vanity ID. */
  | { userUrlId: string; filename: string }

type Found<S extends Prisma.FileSelect> = Prisma.FileGetPayload<{ select: S }>

/** A name typed with spaces also finds the dashed name Flare stored. */
function withDashes(name: string) {
  return name.includes(' ') ? [name, name.replace(/ /g, '-')] : [name]
}

const FILE_SCALAR_COLUMNS: Record<string, string> = {
  id: 'f."id"',
  name: 'f."name"',
  urlPath: 'f."urlPath"',
  mimeType: 'f."mimeType"',
  size: 'f."size"',
  visibility: 'f."visibility"',
  uploadedAt: 'f."uploadedAt"',
  userId: 'f."userId"',
  path: 'f."path"',
  storageTarget: 'f."storageTarget"',
  isOcrProcessed: 'f."isOcrProcessed"',
  ocrText: 'f."ocrText"',
  password: 'f."password"',
  isPaste: 'f."isPaste"',
  ocrConfidence: 'f."ocrConfidence"',
  ocrModel: 'f."ocrModel"',
  ocrQueued: 'f."ocrQueued"',
  ocrTagsPendingAt: 'f."ocrTagsPendingAt"',
  searchIndexPendingAt: 'f."searchIndexPendingAt"',
  searchIndexedAt: 'f."searchIndexedAt"',
  views: 'f."views"',
  downloads: 'f."downloads"',
  uploadOptions: 'f."uploadOptions"',
  folderId: 'f."vaultFolderId" AS "folderId"',
}

const OWNER_FIELDS = new Set(['name', 'image', 'preferences'])

/** The owner a share page or an embed shows, as one JSON object. */
function ownerColumn(value: unknown): string | null {
  const { select = {} } = value as { select?: Record<string, unknown> }
  const fields = Object.keys(select).filter((field) => select[field])
  if (!fields.length || !fields.every((field) => OWNER_FIELDS.has(field)))
    return null
  const pairs = fields.map((field) => `'${field}', o."${field}"`).join(', ')
  return `(SELECT json_build_object(${pairs}) FROM "User" o WHERE o."id" = f."userId") AS "user"`
}

function buildScalarSelectSql(select: Prisma.FileSelect): string | null {
  const columns: string[] = []
  for (const [key, value] of Object.entries(select)) {
    if (!value) continue
    if (value !== true && key !== 'user') return null
    const column =
      key === 'user' ? ownerColumn(value) : FILE_SCALAR_COLUMNS[key]
    if (!column) return null
    columns.push(column)
  }
  return columns.length > 0 ? columns.join(', ') : null
}

async function findByPathPg<S extends Prisma.FileSelect>(
  query: DirectQuery,
  urlPaths: string[],
  columns: string
): Promise<Found<S> | null> {
  if (urlPaths.length === 1) {
    const rows = await query(
      `SELECT ${columns} FROM "File" f WHERE f."urlPath" = $1 LIMIT 1`,
      [urlPaths[0]]
    )
    return (rows[0] as Found<S> | undefined) ?? null
  }
  const rows = await query(
    `SELECT ${columns}
     FROM "File" f
     WHERE f."urlPath" IN ($1, $2)
     ORDER BY CASE WHEN f."urlPath" = $1 THEN 0 ELSE 1 END
     LIMIT 1`,
    [urlPaths[0], urlPaths[1]]
  )
  return (rows[0] as Found<S> | undefined) ?? null
}

async function findFilePg<S extends Prisma.FileSelect>(
  query: DirectQuery,
  locator: FileLocator,
  columns: string
): Promise<Found<S> | null> {
  if ('sharedFolder' in locator) {
    const rows = await query(
      `SELECT ${columns}
       FROM "File" f
       INNER JOIN "VaultFolder" vf ON vf."id" = f."vaultFolderId"
       WHERE f."id" = $1
         AND f."visibility" = 'PUBLIC'
         AND vf."shareToken" = $2
       LIMIT 1`,
      [locator.id, locator.sharedFolder]
    )
    return (rows[0] as Found<S> | undefined) ?? null
  }
  if ('id' in locator) {
    const rows = await query(
      `SELECT ${columns} FROM "File" f WHERE f."id" = $1 LIMIT 1`,
      [locator.id]
    )
    return (rows[0] as Found<S> | undefined) ?? null
  }
  if ('urlPath' in locator) {
    return findByPathPg<S>(query, withDashes(locator.urlPath), columns)
  }
  const { userUrlId, filename } = locator
  const names = withDashes(filename)
  const direct = await findByPathPg<S>(
    query,
    names.map((name) => `/${userUrlId}/${name}`),
    columns
  )
  if (direct) return direct

  if (names.length === 1) {
    const rows = await query(
      `SELECT ${columns}
       FROM "User" u
       INNER JOIN "File" f ON f."urlPath" = '/' || u."urlId" || '/' || $2
       WHERE u."vanityId" = $1
       LIMIT 1`,
      [userUrlId, names[0]]
    )
    return (rows[0] as Found<S> | undefined) ?? null
  }
  const rows = await query(
    `SELECT ${columns}
     FROM "User" u
     INNER JOIN "File" f
       ON f."urlPath" IN (
         '/' || u."urlId" || '/' || $2,
         '/' || u."urlId" || '/' || $3
       )
     WHERE u."vanityId" = $1
     ORDER BY CASE WHEN f."urlPath" = '/' || u."urlId" || '/' || $2 THEN 0 ELSE 1 END
     LIMIT 1`,
    [userUrlId, names[0], names[1]]
  )
  return (rows[0] as Found<S> | undefined) ?? null
}

async function findByPath<S extends Prisma.FileSelect>(
  urlPaths: string[],
  select: S
) {
  for (const urlPath of urlPaths) {
    const file = await prisma.file.findUnique({ where: { urlPath }, select })
    if (file) return file as Found<S>
  }
  return null
}

export async function findFile<S extends Prisma.FileSelect>(
  locator: FileLocator,
  select: S
): Promise<Found<S> | null> {
  const columns = buildScalarSelectSql(select)
  if (!columns) return findFileWithPrisma(locator, select)
  return viaDirectPool(
    (query) => findFilePg<S>(query, locator, columns),
    () => findFileWithPrisma(locator, select)
  )
}

async function findFileWithPrisma<S extends Prisma.FileSelect>(
  locator: FileLocator,
  select: S
): Promise<Found<S> | null> {
  if ('sharedFolder' in locator)
    // Only while the file is public and directly in the folder that link
    // shares: moving it, making it private or unsharing the folder hides it.
    return (await prisma.file.findFirst({
      where: {
        id: locator.id,
        visibility: 'PUBLIC',
        folder: { shareToken: locator.sharedFolder },
      },
      select,
    })) as Found<S> | null
  if ('id' in locator)
    return (await prisma.file.findUnique({
      where: { id: locator.id },
      select,
    })) as Found<S> | null
  // `/api/files/{urlPath}` has never accepted vanity IDs.
  if ('urlPath' in locator)
    return findByPath(withDashes(locator.urlPath), select)
  const { userUrlId, filename } = locator
  const names = withDashes(filename)
  const file = await findByPath(
    names.map((name) => `/${userUrlId}/${name}`),
    select
  )
  if (file) return file
  const owner = await prisma.user.findUnique({
    where: { vanityId: userUrlId },
    select: { urlId: true },
  })
  return owner
    ? findByPath(
        names.map((name) => `/${owner.urlId}/${name}`),
        select
      )
    : null
}

/** What access checks and byte serving read from every file a route sends. */
const deliveredFields = {
  id: true,
  name: true,
  userId: true,
  visibility: true,
  password: true,
  path: true,
  mimeType: true,
  uploadOptions: true,
} satisfies Prisma.FileSelect

export type DeliveredFile = Found<typeof deliveredFields>

type Session = Awaited<ReturnType<typeof getAccessSession>>

export type FileGrant<F> = {
  file: F
  session: Session
  /** The file password the request carried, if any. */
  password: string | null
}

function retryAfter(access: FileAccessDenied): Record<string, string> {
  return access.retryAfterSeconds
    ? { 'Retry-After': String(access.retryAfterSeconds) }
    : {}
}

/**
 * What a kind of route answers when it can't send the file: no file matches,
 * or the requester may not read it. Denials are masked as checkFileAccess
 * decides: a private file is 404 like a missing one.
 */
type Refusal = {
  missing(): Response
  denied(access: FileAccessDenied): Response
}

const missing = () => new Response(null, { status: 404 })

const apiMissing = () =>
  Response.json({ success: false, error: 'File not found' }, { status: 404 })

/** Routes that send stored bytes. No cache may keep a refusal or 404 in their place. */
const content: Refusal = {
  missing: () =>
    new Response(null, {
      status: 404,
      headers: { 'Cache-Control': 'private, no-store' },
    }),
  denied: (access) =>
    new Response(null, {
      status: access.status,
      headers: { 'Cache-Control': 'private, no-store', ...retryAfter(access) },
    }),
}

const refusals = {
  content,
  thumbnail: content,
  /** The `/direct` video lookup, whose refusals carry no cache directive. */
  lookup: {
    missing,
    denied: (access) =>
      new Response(null, {
        status: access.status,
        headers: retryAfter(access),
      }),
  },
  api: {
    missing: apiMissing,
    denied: (access) =>
      // A file the requester may not read answers as a missing one.
      access.reason === 'private'
        ? apiMissing()
        : Response.json(
            {
              success: false,
              error:
                access.reason === 'password_rate_limited'
                  ? `Too many incorrect passwords for this file. Try again in ${retryAfterMinutes(access)} min.`
                  : 'Password required',
            },
            { status: access.status, headers: retryAfter(access) }
          ),
  },
} satisfies Record<string, Refusal>

/**
 * The file password a request carries: in the JSON body of a POST, otherwise
 * in the `password` query parameter. A POST body that isn't JSON carries none.
 */
async function requestPassword(request: Request): Promise<string | null> {
  if (request.method !== 'POST')
    return new URL(request.url).searchParams.get('password')
  try {
    const body = (await readJson(request)) as { password?: string }
    return body.password || null
  } catch {
    return null
  }
}

/**
 * The file a route request names, if the requester may read it, judged by
 * their browser session, the file password they sent and, for password
 * attempt limits, their address. Otherwise the answer of the route's kind of
 * `refusal`. The file becomes the request's audit target, and a denial is
 * recorded as one even when the answer masks it as 404.
 */
export async function authorizeFile<S extends Prisma.FileSelect = object>(
  request: Request,
  locator: FileLocator,
  refusal: keyof typeof refusals,
  select?: S
): Promise<FileGrant<Found<typeof deliveredFields & S>> | Response> {
  // The session also names the request's actor in the audit log, so it is read
  // even when no file matches.
  const [session, found, password] = await Promise.all([
    getAccessSession(),
    findFile(locator, {
      ...deliveredFields,
      ...select,
    } as typeof deliveredFields & S),
    requestPassword(request),
  ])
  const answer: Refusal = refusals[refusal]
  if (!found) return answer.missing()
  // TypeScript can't see the selected fields through the generic payload.
  const file = found as typeof found & DeliveredFile
  setAuditTarget({ type: 'file', id: file.id, name: file.name })
  const access = await checkFileAccess(file, session, password, {
    requester: clientNetwork(request.headers),
  })
  if (access.allowed) return { file, session, password }
  setAuditOutcome('denied')
  return answer.denied(access)
}

/**
 * Whether a page's visitor may read `file`, judged by their browser session,
 * the file password from the page's query and their address.
 */
export async function checkPageAccess(
  file: FileAccessInfo,
  password: string | undefined,
  requestHeaders?: Headers
) {
  const session = await getAccessSession()
  const resolvedHeaders = requestHeaders ?? getRequestHeaders() ?? new Headers()
  const access = await checkFileAccess(file, session, password, {
    requester: clientNetwork(resolvedHeaders),
  })
  return { session, access }
}

type CounterWaiter = {
  resolve: () => void
  reject: (error: unknown) => void
  cleanup: () => void
}

type PendingCount = {
  views: number
  downloads: number
  waiters: Set<CounterWaiter>
}

type CounterEntry = {
  inFlight: Promise<void>
  pending?: PendingCount
}

// A burst of concurrent reads or downloads on one hot file uses at most one
// database row update at a time across both counters. Waiters live in detachable
// sets so timed-out or disconnected callers release their callbacks immediately.
const counterBatches = new Map<string, CounterEntry>()

function settleCounterWaiters(waiters: Set<CounterWaiter>, error?: unknown) {
  const snapshot = [...waiters]
  waiters.clear()
  for (const waiter of snapshot) {
    waiter.cleanup()
    if (error !== undefined) waiter.reject(error)
    else waiter.resolve()
  }
}

function waitForCounter(
  waiters: Set<CounterWaiter>,
  signal?: AbortSignal,
  onDetach?: () => void
): Promise<void> {
  return new Promise<void>((resolve, reject) => {
    const onAbort = () => {
      if (!waiters.delete(waiter)) return
      onDetach?.()
      reject(signal!.reason)
    }
    const waiter: CounterWaiter = {
      resolve,
      reject,
      cleanup: () => signal?.removeEventListener('abort', onAbort),
    }
    waiters.add(waiter)
    signal?.addEventListener('abort', onAbort, { once: true })
  })
}

async function writeCount(
  id: string,
  views: number,
  downloads: number
): Promise<void> {
  const data: Prisma.FileUpdateInput = {}
  if (views > 0) data.views = { increment: views }
  if (downloads > 0) data.downloads = { increment: downloads }
  await prisma.file.update({ where: { id }, data })
}

async function count(
  id: string,
  total: 'views' | 'downloads',
  signal?: AbortSignal
): Promise<void> {
  signal?.throwIfAborted()
  const existing = counterBatches.get(id)
  if (!existing) {
    const entry: CounterEntry = { inFlight: Promise.resolve() }
    const advance = () => {
      const next = entry.pending
      if (!next) {
        if (counterBatches.get(id) === entry) counterBatches.delete(id)
        return
      }
      entry.pending = undefined
      if (next.views <= 0 && next.downloads <= 0) {
        settleCounterWaiters(next.waiters)
        advance()
        return
      }
      entry.inFlight = writeCount(id, next.views, next.downloads).then(
        () => {
          settleCounterWaiters(next.waiters)
          advance()
        },
        (error: unknown) => {
          settleCounterWaiters(next.waiters, error)
          advance()
        }
      )
    }
    const firstWaiters = new Set<CounterWaiter>()
    const wait = waitForCounter(firstWaiters, signal)
    entry.inFlight = writeCount(
      id,
      total === 'views' ? 1 : 0,
      total === 'downloads' ? 1 : 0
    ).then(
      () => {
        settleCounterWaiters(firstWaiters)
        advance()
      },
      (error: unknown) => {
        settleCounterWaiters(firstWaiters, error)
        advance()
      }
    )
    counterBatches.set(id, entry)
    return await wait
  }

  let pending = existing.pending
  if (!pending) {
    pending = { views: 0, downloads: 0, waiters: new Set() }
    existing.pending = pending
  }
  pending[total]++
  const batch = pending

  return await waitForCounter(batch.waiters, signal, () => {
    if (existing.pending === batch) batch[total] = Math.max(0, batch[total] - 1)
  })
}

/** A share page adds a view only when its visitor may see the file. */
export function countView(id: string) {
  return count(
    id,
    'views',
    AbortSignal.timeout(FILE_STREAM_LIMITS.prepareTimeoutMs)
  )
}

export type Delivery = {
  /** Show the bytes or save them. Thumbnails send no disposition. */
  disposition?: 'inline' | 'attachment'
  /**
   * Render the bytes in a sandbox with an opaque origin, so stored HTML, SVG
   * or XML opened directly can't run script as Flare.
   */
  sandbox?: boolean
  /**
   * `Cache-Control` for a public file without a password. Every other file
   * gets `private, no-store`: shared caches key on the URL alone.
   */
  publicCache?: string
  /**
   * The total this response adds to. A download counts once a signed redirect
   * or local stream is ready to send (not on 404, 416, or 503); a view counts
   * only a GET whose bytes are about to be sent.
   */
  count?: 'views' | 'downloads'
  /** Let storage send a download from a signed URL when it has one (S3). */
  signedRedirect?: boolean
  /** Send the whole object without reading its size: no ranges or length. */
  whole?: boolean
  /** More headers for full and partial content. */
  headers?: Record<string, string>
  /**
   * Who this stream counts against for per-requester fairness (`user:<id>` or
   * `ip:<addr>`). Derived from client IP headers when omitted.
   */
  requester?: string | null
  /** Maximum time opening a local stream and writing its counter may hold a slot. */
  prepareTimeoutMs?: number
}

/**
 * `Cache-Control` for bytes of `file`: `publicCache` for a public file without
 * a password, and `private, no-store` for every other file, because shared
 * caches key on the URL alone.
 */
export function cacheHeaders(
  file: Pick<DeliveredFile, 'visibility' | 'password'>,
  publicCache?: string
): Record<string, string> {
  const cache =
    file.visibility === 'PRIVATE' || file.password
      ? 'private, no-store'
      : publicCache
  return cache ? { 'Cache-Control': cache } : {}
}

/**
 * A `416` refuses one request's `Range`, and shared caches key on the URL
 * alone, so none may keep it in place of the file.
 */
const REFUSED_RANGE_CACHE = { 'Cache-Control': 'private, no-store' }

/**
 * The tag of a public file's bytes and name, so a client asks again instead of
 * fetching them again. Flare never rewrites a stored object, and a new upload
 * gets a new path; hashed because that path isn't public. Other files have
 * none: they are sent `no-store`.
 */
function entityTag(file: DeliveredFile, size: number): string | null {
  if (file.visibility !== 'PUBLIC' || file.password) return null
  const version = JSON.stringify([file.path, file.name, file.mimeType, size])
  const hash = createHash('sha256').update(version).digest('base64url')
  return `"${hash.slice(0, 22)}"`
}

/**
 * The tag by which the client already has the file, as it sent it: a proxy
 * that repacks a body makes the tag weak.
 */
function knownTag(request: Request, etag: string | null) {
  if (!etag || request.method === 'POST') return undefined
  const known = request.headers.get('if-none-match')?.split(',') ?? []
  return known
    .map((tag) => (tag.trim() === '*' ? etag : tag.trim()))
    .find((tag) => tag.replace(/^W\//, '') === etag)
}

/** The range to send: none when `If-Range` names another version of the file. */
function requestedRange(request: Request, file: DeliveredFile, size: number) {
  const ifRange = request.headers.get('if-range')
  if (ifRange !== null && ifRange.trim() !== entityTag(file, size)) return null
  return parseByteRange(request.headers.get('range'), size)
}

/**
 * Send the stored bytes of a file the requester may read, honoring one
 * `Range` header. A stored object that is gone answers 404; other storage
 * failures are thrown.
 */
export async function serveFile(
  request: Request,
  file: DeliveredFile,
  delivery: Delivery
): Promise<Response> {
  if (request.signal.aborted) return new Response(null, { status: 204 })
  const cacheControl = cacheHeaders(file, delivery.publicCache)
  const requester =
    delivery.requester !== undefined
      ? delivery.requester
      : fileRequester(request)
  const guard: Record<string, string> = {
    ...(delivery.sandbox ? { 'Content-Security-Policy': 'sandbox' } : {}),
    'X-Content-Type-Options': 'nosniff',
    ...(showsText(file, delivery) ? { Vary: 'Accept-Encoding' } : {}),
  }
  const { name } = file
  const boundedSignal = () => prepareSignal(request, delivery.prepareTimeoutMs)
  try {
    const storage = await getStorageProvider()
    if (delivery.signedRedirect) {
      const url = await storage.getDownloadUrl(file.path, name, file.mimeType)
      if (url) {
        if (delivery.count === 'downloads' && request.method !== 'HEAD')
          await count(file.id, 'downloads', boundedSignal())
        return new Response(null, {
          status: 302,
          headers: { Location: url, ...cacheControl },
        })
      }
    }
    const contentHeaders = {
      'Content-Type': file.mimeType,
      ...(delivery.disposition && {
        'Content-Disposition': contentDisposition(name, delivery.disposition),
      }),
      ...guard,
      ...delivery.headers,
      ...cacheControl,
    }
    // `guard` again: a browser puts these headers in place of the ones it
    // stored, and one a proxy adds must not replace the sandbox alone.
    const notModified = (etag: string) =>
      new Response(null, {
        status: 304,
        headers: { ...guard, ...cacheControl, ETag: etag },
      })
    // Hono answers HEAD by calling GET and dropping the response body
    // without cancelling it. Never open a storage stream for HEAD.
    if (request.method === 'HEAD') {
      const size = await storage.getFileSize(file.path, boundedSignal())
      if (delivery.whole)
        return new Response(null, {
          headers: { ...contentHeaders, 'Content-Length': String(size) },
        })
      const etag = entityTag(file, size)
      const known = knownTag(request, etag)
      if (known) return notModified(known)
      const range = requestedRange(request, file, size)
      if (range === 'unsatisfiable')
        return new Response(null, {
          status: 416,
          headers: {
            'Content-Range': `bytes */${size}`,
            'Accept-Ranges': 'bytes',
            ...guard,
            ...REFUSED_RANGE_CACHE,
          },
        })
      if (!range)
        return new Response(null, {
          headers: {
            ...contentHeaders,
            ...(etag && { ETag: etag }),
            'Accept-Ranges': 'bytes',
            'Content-Length': String(size),
          },
        })
      return new Response(null, {
        status: 206,
        headers: {
          ...contentHeaders,
          ...(etag && { ETag: etag }),
          'Accept-Ranges': 'bytes',
          'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
          'Content-Length': String(range.end - range.start + 1),
        },
      })
    }

    // Reserve a stream slot before calling HeadObject/GetObject or counting
    // downloads so overload never sends unbounded metadata requests to S3 or
    // increments counters for rejected requests.
    const release = await acquireFileStreamSlot(requester, request.signal)
    if (release === 'aborted') return new Response(null, { status: 204 })
    if (release === 'busy') return busyStreamResponse()

    if (delivery.whole) {
      const body = await openOrRelease(release, () =>
        storage.getFileStream(file.path, undefined, request.signal)
      )
      return await respond(
        request,
        file,
        delivery,
        body,
        { headers: contentHeaders },
        release
      )
    }

    const opened = await openOrRelease(release, () =>
      openObject(storage, file.path, request)
    )
    let size: number
    let range: ReturnType<typeof parseByteRange>
    try {
      size =
        opened?.size ?? (await storage.getFileSize(file.path, boundedSignal()))
      // HTTP defines ranges for GET only; HEAD was answered above.
      range =
        request.method === 'POST' ? null : requestedRange(request, file, size)
    } catch (error) {
      release()
      throw error
    }
    const etag = entityTag(file, size)
    const known = knownTag(request, etag)
    if (known) {
      try {
        await countDelivery(request, file, delivery, boundedSignal())
      } finally {
        release()
      }
      return notModified(known)
    }
    if (range === 'unsatisfiable') {
      opened?.body.destroy()
      release()
      return new Response(null, {
        status: 416,
        headers: {
          'Content-Range': `bytes */${size}`,
          'Accept-Ranges': 'bytes',
          ...guard,
          ...REFUSED_RANGE_CACHE,
        },
      })
    }
    const length = range ? range.end - range.start + 1 : size
    const headers: Record<string, string> = {
      ...contentHeaders,
      ...(etag && { ETag: etag }),
      'Accept-Ranges': 'bytes',
      ...(range && {
        'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
      }),
      'Content-Length': String(length),
    }
    const init: ResponseInit = { status: range ? 206 : 200, headers }

    // Bun.serve sends a stream without its length, so a local file goes out
    // as a file body, and an object from other storage of up to 8 MiB as
    // bytes while the process has room for it in memory.
    const local = localFileBody(storage, file.path, range, headers)
    if (local)
      return await respondWithFile(
        request,
        file,
        delivery,
        local,
        init,
        release
      )
    // Storage may have sent another part than this answers with.
    const fits =
      opened?.start === (range?.start ?? 0) && opened.length === length
    if (!fits) opened?.body.destroy()
    const body = fits
      ? opened.body
      : await openOrRelease(release, () =>
          storage.getFileStream(file.path, range ?? undefined, request.signal)
        )
    const room = sendsStreamsWithoutLength() ? reserveSizedBody(length) : null
    if (room)
      return await respondWithBytes(
        request,
        file,
        delivery,
        body,
        init,
        length,
        release,
        room
      )
    return await respond(request, file, delivery, body, init, release)
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 204 })
    if (!isMissingObject(error)) throw error
    logger.error('File serve error:', error)
    return refusals.content.missing()
  }
}

/**
 * The bytes a request asks for with the object's size, in one request to
 * storage that would otherwise need two (S3). Null when the size has to be
 * asked for first.
 */
async function openObject(
  storage: StorageProvider,
  path: string,
  request: Request
) {
  // A client that has a copy may need no bytes.
  if (!storage.openObject || request.headers.has('if-none-match')) return null
  const range = parseByteRange(request.headers.get('range'), Infinity)
  // Only the size tells where the last N bytes start.
  if (range === 'unsatisfiable' || range?.start === Infinity) return null
  const { start, end } = range ?? {}
  return storage.openObject(
    path,
    range ? { start, end: end === Infinity ? undefined : end } : undefined,
    request.signal
  )
}

/** Add the view or download `delivery` counts for this request. */
async function countDelivery(
  request: Request,
  file: DeliveredFile,
  delivery: Delivery,
  signal: AbortSignal
) {
  if (delivery.count === 'views' && request.method === 'GET')
    await count(file.id, 'views', signal)
  else if (delivery.count === 'downloads' && request.method !== 'HEAD')
    await count(file.id, 'downloads', signal)
}

/** Whether this sends a text file to be shown, which goes out gzipped. */
function showsText(file: DeliveredFile, delivery: Delivery) {
  return (
    delivery.disposition === 'inline' &&
    (isTextKind(fileKind(file).kind) || file.mimeType === 'image/svg+xml')
  )
}

/**
 * The answer with `body`, gzipped when it is a whole text file to be shown, the
 * client takes gzip and memory has room. Private files too: the stored bytes
 * hold nothing a request chose, so their packed length tells no more than their
 * own.
 */
async function bytesResponse(
  request: Request,
  file: DeliveredFile,
  delivery: Delivery,
  body: Blob | ArrayBuffer,
  init: ResponseInit & { headers: Headers }
): Promise<Response> {
  const { headers } = init
  const length = Number(headers.get('content-length'))
  const packs =
    showsText(file, delivery) &&
    !request.headers.has('range') &&
    worthCompressing(length) &&
    acceptsEncoding(request.headers.get('accept-encoding'), 'gzip')
  // A local file goes into memory for this; bytes from S3 have their room.
  const room =
    packs && body instanceof Blob ? reserveSizedBody(length) : undefined
  if (!packs || room === null) return new Response(body, init)
  try {
    const packed = await gzipBytes(
      new Uint8Array(body instanceof Blob ? await body.arrayBuffer() : body)
    )
    headers.set('Content-Encoding', 'gzip')
    headers.set('Content-Length', String(packed.byteLength))
    // Ranges and a strong tag are of the stored bytes.
    headers.delete('Accept-Ranges')
    const etag = headers.get('etag')
    if (etag) headers.set('ETag', `W/${etag}`)
    room?.holdUntilSent()
    return new Response(packed, init)
  } catch (error) {
    room?.release()
    throw error
  }
}

/**
 * Answer with a local file that Bun sends itself, with its length. The stream
 * slot covers counting and checking the file; Bun's idle timeout then covers
 * the transfer.
 */
async function respondWithFile(
  request: Request,
  file: DeliveredFile,
  delivery: Delivery,
  local: LocalFileBody,
  init: ResponseInit,
  release: () => void
): Promise<Response> {
  try {
    // Invalid headers throw here, before a view or download is counted.
    const headers = new Headers(init.headers)
    const signal = prepareSignal(request, delivery.prepareTimeoutMs)
    // Bun opens the file only after this returns. One that can't be opened
    // fails before its view or download is counted, and one deleted while it
    // was counted answers 404 rather than Bun's error.
    await local.check(signal)
    await countDelivery(request, file, delivery, signal)
    await local.check(signal)
    if (request.signal.aborted) return new Response(null, { status: 204 })
    return await bytesResponse(request, file, delivery, local.body, {
      ...init,
      headers,
    })
  } finally {
    release()
  }
}

/**
 * Answer with the `length` bytes of `body` read into memory, so the response
 * carries its length, and keep their `room` in the budget until the server
 * has sent them. A body that ends early or runs long is an error rather than
 * a response that breaks after its headers were sent. A body storage is slow
 * to send is streamed instead, without a length, from the bytes already read.
 */
async function respondWithBytes(
  request: Request,
  file: DeliveredFile,
  delivery: Delivery,
  body: Readable,
  init: ResponseInit,
  length: number,
  release: () => void,
  room: SizedBodyReservation
): Promise<Response> {
  let streamed = false
  let held = false
  try {
    const headers = new Headers(init.headers)
    const signal = prepareSignal(request, delivery.prepareTimeoutMs)
    const prepareTimeoutMs =
      delivery.prepareTimeoutMs ?? FILE_STREAM_LIMITS.prepareTimeoutMs
    const started = performance.now()
    const bytes = await readSizedBody(body, length, {
      idleMs: prepareTimeoutMs,
      signal,
    })
    if (!bytes) {
      // The bytes already read go out from memory first, so they keep the
      // body's room until the response has been sent.
      room.holdUntilSent()
      held = true
      streamed = true
      // The wait counts toward the same preparation deadline.
      const left = prepareTimeoutMs - (performance.now() - started)
      return await respond(
        request,
        file,
        { ...delivery, prepareTimeoutMs: Math.max(0, left) },
        body,
        init,
        release
      )
    }
    await countDelivery(request, file, delivery, signal)
    if (request.signal.aborted) return new Response(null, { status: 204 })
    const response = await bytesResponse(request, file, delivery, bytes, {
      ...init,
      headers,
    })
    room.holdUntilSent()
    held = true
    return response
  } finally {
    if (!held) room.release()
    if (!streamed) {
      body.destroy()
      release()
    }
  }
}

/**
 * Answer with `body` as a stream. Local files open asynchronously, so a missing
 * one fails before its view or download is counted.
 */
function respond(
  request: Request,
  file: DeliveredFile,
  delivery: Delivery,
  body: Readable,
  init: ResponseInit,
  release: () => void
): Promise<Response> {
  return openGuardedStreamResponse(request, body, init, release, {
    prepareTimeoutMs: delivery.prepareTimeoutMs,
    onReady: (signal) => countDelivery(request, file, delivery, signal),
  })
}
