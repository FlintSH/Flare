import type { Prisma } from '@prisma/client'
import { once } from 'node:events'
import { ReadStream } from 'node:fs'
import { Readable } from 'node:stream'

import { setAuditOutcome, setAuditTarget } from '@/lib/audit'
import { getAccessSession } from '@/lib/auth'
import { type DirectQuery, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { parseByteRange } from '@/lib/http/byte-range'
import { readJson } from '@/lib/http/request'
import { loggers } from '@/lib/logger'
import { getRequestHeaders } from '@/lib/runtime/request-scope'
import { clientNetwork } from '@/lib/security/client-ip'
import { sanitizeDisplayName } from '@/lib/security/paths'
import { getStorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'

import {
  type FileAccessDenied,
  type FileAccessInfo,
  checkFileAccess,
  retryAfterMinutes,
} from './access'
import { contentDisposition } from './content-disposition'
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
  isStreamAbort,
  toGuardedWebStream,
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

function buildScalarSelectSql(select: Prisma.FileSelect): string | null {
  const columns: string[] = []
  for (const [key, value] of Object.entries(select)) {
    if (!value) continue
    if (value !== true) return null
    const column = FILE_SCALAR_COLUMNS[key]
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

// Route bundles share one per-file counter coalescer so a burst of concurrent
// reads or downloads on one hot file uses at most one database row update at a
// time across both counters. Waiters live in detachable sets so timed-out or
// disconnected callers release their callbacks immediately.
const counterKey = Symbol.for('flare.files.counter-batches')
const counterState = globalThis as typeof globalThis & {
  [counterKey]?: Map<string, CounterEntry>
}
const counterBatches = (counterState[counterKey] ??= new Map())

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
  }
  // The header keeps a `..` in a name, as archive members need, but stored
  // files have always been sent without one.
  const name = sanitizeDisplayName(file.name)
  const prepareTimeoutMs =
    delivery.prepareTimeoutMs ?? FILE_STREAM_LIMITS.prepareTimeoutMs
  const boundedSignal = () =>
    AbortSignal.any([request.signal, AbortSignal.timeout(prepareTimeoutMs)])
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
    // Hono answers HEAD by calling GET and dropping the response body
    // without cancelling it. Never open a storage stream for HEAD.
    if (request.method === 'HEAD') {
      const size = await storage.getFileSize(file.path, boundedSignal())
      if (delivery.whole)
        return new Response(null, {
          headers: { ...contentHeaders, 'Content-Length': String(size) },
        })
      const range = parseByteRange(request.headers.get('range'), size)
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
            'Accept-Ranges': 'bytes',
            'Content-Length': String(size),
          },
        })
      return new Response(null, {
        status: 206,
        headers: {
          ...contentHeaders,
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
      let body: Readable
      try {
        body = await storage.getFileStream(file.path, undefined, request.signal)
      } catch (error) {
        release()
        throw error
      }
      return await respond(
        request,
        file,
        delivery,
        body,
        { headers: contentHeaders },
        release
      )
    }

    let size: number
    let range: ReturnType<typeof parseByteRange>
    try {
      size = await storage.getFileSize(file.path, boundedSignal())
      // HTTP defines ranges for GET only; HEAD was answered above.
      range =
        request.method === 'POST'
          ? null
          : parseByteRange(request.headers.get('range'), size)
    } catch (error) {
      release()
      throw error
    }
    if (range === 'unsatisfiable') {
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
    let body: Readable
    try {
      body = await storage.getFileStream(
        file.path,
        range ?? undefined,
        request.signal
      )
    } catch (error) {
      release()
      throw error
    }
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
    if (request.signal.aborted || isStreamAbort(error))
      return new Response(null, { status: 204 })
    if (!isMissingObject(error)) throw error
    logger.error('File serve error:', error as Error)
    return refusals.content.missing()
  }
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

function prepareSignalFor(request: Request, delivery: Delivery) {
  return AbortSignal.any([
    request.signal,
    AbortSignal.timeout(
      delivery.prepareTimeoutMs ?? FILE_STREAM_LIMITS.prepareTimeoutMs
    ),
  ])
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
    const signal = prepareSignalFor(request, delivery)
    // Bun opens the file only after this returns. One that can't be opened
    // fails before its view or download is counted, and one deleted while it
    // was counted answers 404 rather than Bun's error.
    await local.check(signal)
    await countDelivery(request, file, delivery, signal)
    await local.check(signal)
    if (request.signal.aborted) return new Response(null, { status: 204 })
    return new Response(local.body, { ...init, headers })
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
    const signal = prepareSignalFor(request, delivery)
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
    const response = new Response(bytes, { ...init, headers })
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
 * Answer with `body`, which this function owns until the response does: if
 * anything fails, stalls past `prepareTimeoutMs`, or closes first, the stream
 * is destroyed and `release` frees its slot. Local files open asynchronously,
 * so a missing one fails here, before a view or download is counted.
 */
async function respond(
  request: Request,
  file: DeliveredFile,
  delivery: Delivery,
  body: Readable,
  init: ResponseInit,
  release: () => void
): Promise<Response> {
  let failure: Error | null = body.errored
  const prepareAbort = new AbortController()
  const prepareTimeoutMs =
    delivery.prepareTimeoutMs ?? FILE_STREAM_LIMITS.prepareTimeoutMs
  const prepareTimer = setTimeout(() => {
    prepareAbort.abort(
      Object.assign(new Error('File response preparation timed out'), {
        name: 'TimeoutError',
      })
    )
  }, prepareTimeoutMs)
  prepareTimer.unref?.()

  const onError = (error: Error) => {
    failure = error
    prepareAbort.abort(error)
  }
  const onBodyClosedEarly = () => {
    prepareAbort.abort(
      failure ?? new Error('Storage stream closed before serving')
    )
  }
  const cleanupPrepare = () => {
    clearTimeout(prepareTimer)
    body.off('close', onBodyClosedEarly)
  }
  const destroyBody = () => {
    cleanupPrepare()
    if (body.closed) {
      body.off('error', onError)
    } else {
      // Keep the listener through asynchronous destruction.
      body.once('close', () => body.off('error', onError))
      body.destroy()
    }
    release()
  }
  // Keep errors handled and bytes paused until the open and the count finish.
  body.on('error', onError)
  body.once('close', onBodyClosedEarly)
  body.pause()
  const prepareSignal = AbortSignal.any([request.signal, prepareAbort.signal])
  try {
    if (request.signal.aborted) {
      destroyBody()
      return new Response(null, { status: 204 })
    }
    if (body.destroyed)
      throw failure ?? new Error('Storage stream closed before serving')
    if (body instanceof ReadStream && body.pending)
      await once(body, 'open', { signal: prepareSignal })
    if (failure) throw failure
    // Invalid headers throw here, before a view or download is counted.
    const checkedHeaders = new Headers(init.headers)
    if (request.signal.aborted) {
      destroyBody()
      return new Response(null, { status: 204 })
    }
    await countDelivery(request, file, delivery, prepareSignal)
    if (failure) throw failure
    if (body.destroyed || body.closed)
      throw failure ?? new Error('Storage stream closed before serving')
    if (request.signal.aborted) {
      destroyBody()
      return new Response(null, { status: 204 })
    }
    cleanupPrepare()
    const stream = toGuardedWebStream(body, {
      signal: request.signal,
      onClose: release,
    })
    // The guarded response body now owns errors, cancellation, and `release`.
    body.off('error', onError)
    return new Response(stream, { ...init, headers: checkedHeaders })
  } catch (error) {
    destroyBody()
    if (failure) throw failure
    if (prepareAbort.signal.aborted && !request.signal.aborted)
      throw prepareAbort.signal.reason instanceof Error
        ? prepareAbort.signal.reason
        : new Error('File response preparation aborted')
    throw error
  }
}
