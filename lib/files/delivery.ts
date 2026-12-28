import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import { type FileHandle, open, stat } from 'node:fs/promises'
import type { Readable } from 'node:stream'

import { setAuditOutcome, setAuditTarget } from '@/lib/audit'
import { getAccessSession } from '@/lib/auth'
import {
  type ConfigRevision,
  cachedConfigRevision,
  noteRequestConfigRevision,
} from '@/lib/config'
import { countFile } from '@/lib/database/counts'
import { type DirectQuery, neverSaved, viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { parseByteRange } from '@/lib/http/byte-range'
import {
  acceptsEncoding,
  gzipBytes,
  worthCompressing,
} from '@/lib/http/compression'
import { hasQuery, readJson } from '@/lib/http/request'
import { loggers } from '@/lib/logger'
import { getRequestHeaders } from '@/lib/runtime/request-scope'
import { getStorageProvider } from '@/lib/storage'
import { isMissingObject } from '@/lib/storage/missing'
import type { StorageProvider } from '@/lib/storage/types'
import { untilAborted } from '@/lib/storage/unanswered'

import {
  type FileAccessDenied,
  type FileAccessInfo,
  checkFileAccess,
  retryAfterMinutes,
} from './access'
import { contentDisposition } from './content-disposition'
import { secondsToExpiry } from './expiry-notice'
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
  createPrepareScope,
  fileRequester,
  openGuardedStreamResponse,
  openOrRelease,
  requestClientNetwork,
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

/**
 * A share link is looked up by its owner's URL ID and then, when that finds
 * nothing, by their vanity ID. A private file takes both lookups too: it
 * answers like a missing one, and must not do so sooner.
 */
const isPrivate = (file: object) =>
  (file as { visibility?: string }).visibility === 'PRIVATE'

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

const scalarSelectSqlCache = new WeakMap<Prisma.FileSelect, string | null>()

function buildScalarSelectSql(select: Prisma.FileSelect): string | null {
  const cached = scalarSelectSqlCache.get(select)
  if (cached !== undefined) return cached
  const columns: string[] = []
  for (const [key, value] of Object.entries(select)) {
    if (!value) continue
    if (value !== true && key !== 'user') {
      scalarSelectSqlCache.set(select, null)
      return null
    }
    const column =
      key === 'user' ? ownerColumn(value) : FILE_SCALAR_COLUMNS[key]
    if (!column) {
      scalarSelectSqlCache.set(select, null)
      return null
    }
    columns.push(column)
  }
  const sql = columns.length > 0 ? columns.join(', ') : null
  scalarSelectSqlCache.set(select, sql)
  return sql
}

function stripConfigRev<T>(row: T | undefined, withConfig: boolean): T | null {
  if (!row) return null
  if (!withConfig) return row
  const { __cfgId, __cfgXmin, ...rest } = row as T & {
    __cfgId?: string | null
    __cfgXmin?: string | null
  }
  noteRequestConfigRevision(
    __cfgId && __cfgXmin ? { id: __cfgId, xmin: __cfgXmin } : null
  )
  return rest as T
}

async function findByPathPg<S extends Prisma.FileSelect>(
  query: DirectQuery,
  urlPaths: string[],
  columns: string,
  withConfig = false
): Promise<Found<S> | null> {
  const cfgSelect = withConfig
    ? ', c."id" AS "__cfgId", c.xmin::text AS "__cfgXmin"'
    : ''
  const cfgJoin = withConfig
    ? ` LEFT JOIN "Config" c ON c."key" = 'flare_config'`
    : ''
  if (urlPaths.length === 1) {
    const rows = await query(
      `SELECT ${columns}${cfgSelect} FROM "File" f${cfgJoin} WHERE f."urlPath" = $1 LIMIT 1`,
      [urlPaths[0]]
    )
    return stripConfigRev(rows[0] as Found<S> | undefined, withConfig)
  }
  const rows = await query(
    `SELECT ${columns}${cfgSelect}
     FROM "File" f${cfgJoin}
     WHERE f."urlPath" IN ($1, $2)
     ORDER BY CASE WHEN f."urlPath" = $1 THEN 0 ELSE 1 END
     LIMIT 1`,
    [urlPaths[0], urlPaths[1]]
  )
  return stripConfigRev(rows[0] as Found<S> | undefined, withConfig)
}

async function findFilePg<S extends Prisma.FileSelect>(
  query: DirectQuery,
  locator: FileLocator,
  columns: string,
  withConfig = false
): Promise<Found<S> | null> {
  const cfgSelect = withConfig
    ? ', c."id" AS "__cfgId", c.xmin::text AS "__cfgXmin"'
    : ''
  const cfgJoin = withConfig
    ? ` LEFT JOIN "Config" c ON c."key" = 'flare_config'`
    : ''
  if ('sharedFolder' in locator) {
    const rows = await query(
      `SELECT ${columns}${cfgSelect}
       FROM "File" f
       INNER JOIN "VaultFolder" vf ON vf."id" = f."vaultFolderId" AND vf."userId" = f."userId"${cfgJoin}
       WHERE f."id" = $1
         AND f."visibility" = 'PUBLIC'
         AND vf."shareToken" = $2
       LIMIT 1`,
      [locator.id, locator.sharedFolder]
    )
    return stripConfigRev(rows[0] as Found<S> | undefined, withConfig)
  }
  if ('id' in locator) {
    const rows = await query(
      `SELECT ${columns}${cfgSelect} FROM "File" f${cfgJoin} WHERE f."id" = $1 LIMIT 1`,
      [locator.id]
    )
    return stripConfigRev(rows[0] as Found<S> | undefined, withConfig)
  }
  if ('urlPath' in locator) {
    return findByPathPg<S>(
      query,
      withDashes(locator.urlPath),
      columns,
      withConfig
    )
  }
  const { userUrlId, filename } = locator
  const names = withDashes(filename)
  const direct = await findByPathPg<S>(
    query,
    names.map((name) => `/${userUrlId}/${name}`),
    columns,
    withConfig
  )
  if (direct && !isPrivate(direct)) return direct

  if (names.length === 1) {
    const rows = await query(
      `SELECT ${columns}${cfgSelect}
       FROM "User" u
       INNER JOIN "File" f ON f."urlPath" = '/' || u."urlId" || '/' || $2${cfgJoin}
       WHERE u."vanityId" = $1
       LIMIT 1`,
      [userUrlId, names[0]]
    )
    return direct ?? stripConfigRev(rows[0] as Found<S> | undefined, withConfig)
  }
  const rows = await query(
    `SELECT ${columns}${cfgSelect}
     FROM "User" u
     INNER JOIN "File" f
       ON f."urlPath" IN (
         '/' || u."urlId" || '/' || $2,
         '/' || u."urlId" || '/' || $3
       )${cfgJoin}
     WHERE u."vanityId" = $1
     ORDER BY CASE WHEN f."urlPath" = '/' || u."urlId" || '/' || $2 THEN 0 ELSE 1 END
     LIMIT 1`,
    [userUrlId, names[0], names[1]]
  )
  return direct ?? stripConfigRev(rows[0] as Found<S> | undefined, withConfig)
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

function findFileInternal<S extends Prisma.FileSelect>(
  locator: FileLocator,
  select: S,
  withConfig: boolean
): Promise<Found<S> | null> {
  const columns = buildScalarSelectSql(select)
  if (!columns) return findFileWithPrisma(locator, select)
  return viaDirectPool(
    (query) => findFilePg<S>(query, locator, columns, withConfig),
    () => findFileWithPrisma(locator, select)
  )
}

export async function findFile<S extends Prisma.FileSelect>(
  locator: FileLocator,
  select: S
): Promise<Found<S> | null> {
  return findFileInternal(locator, select, false)
}

/**
 * Loads a public share page's file together with the live `"Config"` revision
 * and, when the file is unambiguously public, unpassworded, non-expiring, and
 * uncontended against a validated cached config revision, atomically records
 * the view in the same PostgreSQL round-trip. Falls back to `findFile` (with
 * `viewCounted: false`) for vanity IDs, spaces in filenames, locked rows, or
 * non-direct-pool environments. Without `counts` it only looks the file up.
 */
export async function findShareFileWithViewCount<S extends Prisma.FileSelect>(
  locator: { userUrlId: string; filename: string },
  select: S,
  counts = true
): Promise<{
  file: Found<S> | null
  configRev: ConfigRevision | null | undefined
  viewCounted: boolean
}> {
  const columns = buildScalarSelectSql(select)
  const names = withDashes(locator.filename)
  if (!columns || names.length !== 1) {
    // Without the settings' revision, which a missing file has no row for.
    const file = await findFile(locator, select)
    return { file, configRev: undefined, viewCounted: false }
  }
  const cached = cachedConfigRevision()
  const directPath = `/${locator.userUrlId}/${names[0]}`
  const withPrisma = async (viewCounted: boolean) => ({
    file: await findFileWithPrisma(locator, select),
    configRev: undefined,
    viewCounted,
  })
  return viaDirectPool<{
    file: Found<S> | null
    configRev: ConfigRevision | null | undefined
    viewCounted: boolean
  }>(
    async (query) => {
      const [row] = await query<
        Found<S> & {
          __cfgId: string | null
          __cfgXmin: string | null
          __viewCounted: boolean
          id?: string | null
        }
      >(
        `WITH cfg AS (
           SELECT "id", xmin::text AS "xmin"
           FROM "Config" WHERE "key" = 'flare_config'
         ),
         found AS (
           SELECT ${columns}
           FROM "File" f
           WHERE f."urlPath" = $1
           LIMIT 1
         ),
         eligible AS (
           SELECT f."id"
           FROM "File" f
           JOIN found ON found."id" = f."id"
           JOIN cfg ON cfg."id" = $2 AND cfg."xmin" = $3
           WHERE $4::boolean
             AND f."visibility" = 'PUBLIC'
             AND COALESCE(f."password", '') = ''
             AND (
               f."uploadOptions"->>'expiresAt' IS NULL
               OR f."uploadOptions"->>'lastAppliedExpiryEvent' IS NOT NULL
             )
           FOR NO KEY UPDATE OF f SKIP LOCKED
         ),
         sync_off AS MATERIALIZED (
           SELECT set_config('synchronous_commit', 'off', true)
           WHERE EXISTS (SELECT 1 FROM eligible)
         ),
         bumped AS (
           UPDATE "File" t
           SET "views" = LEAST(t."views"::bigint + 1, 2147483647)
           FROM eligible, sync_off
           WHERE t."id" = eligible."id"
           RETURNING t."id"
         )
         SELECT cfg."id" AS "__cfgId",
                cfg."xmin" AS "__cfgXmin",
                EXISTS (SELECT 1 FROM bumped) AS "__viewCounted",
                found.*
         FROM (SELECT 1) AS _
         LEFT JOIN cfg ON true
         LEFT JOIN found ON true`,
        [
          directPath,
          cached?.id ?? '',
          cached?.xmin ?? '',
          counts && Boolean(cached),
        ]
      )
      const configRev =
        row?.__cfgId && row.__cfgXmin
          ? { id: row.__cfgId, xmin: row.__cfgXmin }
          : null
      let direct: Found<S> | null = null
      if (row?.id) {
        const {
          __cfgId: _cfgId,
          __cfgXmin: _cfgXmin,
          __viewCounted,
          ...file
        } = row
        direct = file as unknown as Found<S>
        if (!isPrivate(direct))
          return {
            file: direct,
            configRev,
            viewCounted: Boolean(__viewCounted),
          }
      }
      // Vanity ID fallback: reuse the live config revision already read above.
      const rows = await query(
        `SELECT ${columns}
         FROM "User" u
         INNER JOIN "File" f ON f."urlPath" = '/' || u."urlId" || '/' || $2
         WHERE u."vanityId" = $1
         LIMIT 1`,
        [locator.userUrlId, names[0]]
      )
      return {
        file: direct ?? (rows[0] as Found<S> | undefined) ?? null,
        configRev,
        viewCounted: false,
      }
    },
    () => withPrisma(false),
    (error) => withPrisma(counts && Boolean(cached) && mayHaveCounted(error))
  )
}

async function findFileWithPrisma<S extends Prisma.FileSelect>(
  locator: FileLocator,
  select: S
): Promise<Found<S> | null> {
  if ('sharedFolder' in locator) {
    // Prisma can't compare columns on different models. Recheck the token
    // when reading the file in case sharing changed after the owner lookup.
    const folder = await prisma.vaultFolder.findUnique({
      where: { shareToken: locator.sharedFolder },
      select: { userId: true },
    })
    if (!folder) return null
    return (await prisma.file.findFirst({
      where: {
        id: locator.id,
        userId: folder.userId,
        visibility: 'PUBLIC',
        folder: { shareToken: locator.sharedFolder },
      },
      select,
    })) as Found<S> | null
  }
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
  if (file && !isPrivate(file)) return file
  const owner = await prisma.user.findUnique({
    where: { vanityId: userUrlId },
    select: { urlId: true },
  })
  return owner && !file
    ? findByPath(
        names.map((name) => `/${owner.urlId}/${name}`),
        select
      )
    : file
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

// The request holds a file admission while its body is read, so a sender that
// is slow or never finishes must not keep it.
const PASSWORD_BODY_TIMEOUT_MS = 5_000

/**
 * The file password a request carries: in the JSON body of a POST, otherwise
 * in the `password` query parameter. A POST body that isn't JSON, or doesn't
 * arrive in time, carries none.
 */
async function requestPassword(request: Request): Promise<string | null> {
  if (request.method !== 'POST') {
    if (!request.url.includes('?')) return null
    return new URL(request.url).searchParams.get('password')
  }
  try {
    const { password } = (await readJson(request, {
      signal: AbortSignal.any([
        request.signal,
        AbortSignal.timeout(PASSWORD_BODY_TIMEOUT_MS),
      ]),
    })) as { password?: unknown }
    return typeof password === 'string' && password ? password : null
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
  const fields = select
    ? ({
        ...deliveredFields,
        ...select,
      } as typeof deliveredFields & S)
    : (deliveredFields as typeof deliveredFields & S)
  let session: Session
  let found: Found<typeof deliveredFields & S> | null
  let password: string | null
  if (request.method !== 'POST' && !hasQuery(request)) {
    password = null
    ;[session, found] = await Promise.all([
      getAccessSession(),
      findFileInternal(locator, fields, true),
    ])
  } else {
    ;[session, found, password] = await Promise.all([
      getAccessSession(),
      findFileInternal(locator, fields, true),
      requestPassword(request),
    ])
  }
  const answer: Refusal = refusals[refusal]
  if (!found) return answer.missing()
  // TypeScript can't see the selected fields through the generic payload.
  const file = found as typeof found & DeliveredFile
  setAuditTarget({ type: 'file', id: file.id, name: file.name })
  const access = await checkFileAccess(file, session, password, {
    requester: file.password ? requestClientNetwork(request.headers) : null,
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
  const requester = file.password
    ? requestClientNetwork(
        requestHeaders ?? getRequestHeaders() ?? new Headers()
      )
    : null
  const access = await checkFileAccess(file, session, password, { requester })
  return { session, access }
}

/** Counts nothing for a visitor who left or a file that took too long. */
async function count(
  id: string,
  total: 'views' | 'downloads',
  signal: AbortSignal
) {
  signal.throwIfAborted()
  await countFile(id, total)
}

/**
 * Whether a lookup that counts a view may have saved it, though its answer
 * never came. It isn't counted again then.
 */
function mayHaveCounted(error: unknown) {
  if (neverSaved(error)) return false
  loggers.db.warn('May have lost some views and downloads')
  return true
}

/** A share page adds a view only when its visitor may see the file. */
export function countView(id: string) {
  return countFile(id, 'views')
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
  /** Canonical file URL path for warm local raw fast-path hinting. */
  hintUrlPath?: string
}

/**
 * `Cache-Control` for bytes of `file`: `publicCache` for a public file without
 * a password, and `private, no-store` for every other file, because shared
 * caches key on the URL alone. Nobody purges them when a file expires, so they
 * are told to keep it no longer than that.
 */
export function cacheHeaders(
  file: Pick<DeliveredFile, 'visibility' | 'password' | 'uploadOptions'>,
  publicCache?: string
): Record<string, string> {
  if (file.visibility === 'PRIVATE' || file.password)
    return { 'Cache-Control': 'private, no-store' }
  if (!publicCache) return {}
  const left = secondsToExpiry(file.uploadOptions)
  return {
    'Cache-Control':
      left === null
        ? publicCache
        : publicCache.replace(/\d+/g, (age) =>
            String(Math.min(Number(age), left))
          ),
  }
}

/**
 * A `416` refuses one request's `Range`, and shared caches key on the URL
 * alone, so none may keep it in place of the file.
 */
const REFUSED_RANGE_CACHE = { 'Cache-Control': 'private, no-store' }

/**
 * The type to send. The stored one is what the uploader claimed, and one that
 * can't be a header value would fail every answer.
 */
function sentType(file: DeliveredFile) {
  const type = file.mimeType.trim()
  return /[^\t\x20-\x7e\x80-\xff]/.test(type)
    ? 'application/octet-stream'
    : type
}

const ETAG_CACHE_MAX = 512
const etagCache = new Map<string, string>()

/**
 * The tag of a public file's bytes and name, so a client asks again instead of
 * fetching them again. Flare never rewrites a stored object, and a new upload
 * gets a new path; hashed because that path isn't public. Other files have
 * none: they are sent `no-store`.
 */
function entityTag(file: DeliveredFile, size: number): string | null {
  if (file.visibility !== 'PUBLIC' || file.password) return null
  const key = `${file.path}\0${file.name}\0${file.mimeType}\0${size}`
  const cached = etagCache.get(key)
  if (cached !== undefined) return cached
  const version = JSON.stringify([file.path, file.name, file.mimeType, size])
  const hash = createHash('sha256').update(version).digest('base64url')
  const tag = `"${hash.slice(0, 22)}"`
  if (etagCache.size >= ETAG_CACHE_MAX) {
    const oldest = etagCache.keys().next().value
    if (oldest !== undefined) etagCache.delete(oldest)
  }
  etagCache.set(key, tag)
  return tag
}

const GZIP_CACHE_MAX_BYTES = 8 * 1024 * 1024
const RAW_CACHE_MAX_BYTES = 4 * 1024 * 1024
const RAW_CACHE_FILE_MAX_BYTES = 64 * 1024
const LOCAL_RAW_HINT_MAX = 512

type LocalRawHint = { filePath: string; fullPath: string }
const localRawHints = new Map<string, LocalRawHint>()

function rememberLocalRawHint(
  urlPath: string | undefined,
  filePath: string,
  fullPath: string
) {
  if (!urlPath) return
  if (localRawHints.has(urlPath)) localRawHints.delete(urlPath)
  else if (localRawHints.size >= LOCAL_RAW_HINT_MAX) {
    const oldest = localRawHints.keys().next().value
    if (oldest !== undefined) localRawHints.delete(oldest)
  }
  localRawHints.set(urlPath, { filePath, fullPath })
}

const rawFastSelect = { ...deliveredFields, isPaste: true } as const
type RawFastFile = Found<typeof rawFastSelect>

/**
 * 1-RTT fast path for warm public local `/raw` requests: verifies the file on
 * disk via `stat` + LRU cache hit first, then validates live DB visibility,
 * password, expiry, path, and `Config` revision while atomically incrementing
 * `views` (`SKIP LOCKED`, `synchronous_commit = off`) in a single PostgreSQL
 * round-trip. Returns `null` on any miss or condition change so the caller
 * runs the full standard path with zero views counted, or `'counted'` when the
 * connection broke and that path must not count the view again.
 */
export async function servePublicRawFast(
  request: Request,
  locator: { userUrlId: string; filename: string },
  delivery: Delivery
): Promise<Response | 'counted' | null> {
  if (
    request.method !== 'GET' ||
    request.signal.aborted ||
    !sendsStreamsWithoutLength() ||
    !delivery.disposition ||
    delivery.count !== 'views' ||
    request.headers.has('range') ||
    request.headers.get('cookie') ||
    hasQuery(request)
  )
    return null

  const names = withDashes(locator.filename)
  if (names.length !== 1) return null
  const directPath = `/${locator.userUrlId}/${names[0]}`
  const hint = localRawHints.get(directPath)
  if (!hint) return null
  const cachedRev = cachedConfigRevision()
  if (!cachedRev) return null
  const columns = buildScalarSelectSql(rawFastSelect)
  if (!columns) return null

  const requester =
    delivery.requester !== undefined
      ? delivery.requester
      : fileRequester(request)
  const release = await acquireFileStreamSlot(requester, request.signal)
  if (release === 'aborted') return new Response(null, { status: 204 })
  if (release === 'busy') return busyStreamResponse()

  let prepare: ReturnType<typeof createPrepareScope> | undefined
  let fallbackFile: RawFastFile | null = null
  let response: Response | null = null
  try {
    const signal = (prepare = createPrepareScope(
      request,
      delivery.prepareTimeoutMs
    )).signal
    let stats: Awaited<ReturnType<typeof stat>>
    try {
      const stating = stat(hint.fullPath)
      stating.catch(() => {})
      stats = await untilAborted(stating, signal)
    } catch {
      localRawHints.delete(directPath)
      return null
    }

    const { size } = stats
    const acceptsGzip = acceptsEncoding(
      request.headers.get('accept-encoding'),
      'gzip'
    )
    const cachedGzip =
      worthCompressing(size) && acceptsGzip
        ? gzipCacheGet(hint.fullPath, stats)
        : null
    const cachedRaw =
      size > 0 && size <= RAW_CACHE_FILE_MAX_BYTES
        ? rawCacheGet(hint.fullPath, stats)
        : null
    if (!cachedGzip && !cachedRaw) {
      localRawHints.delete(directPath)
      return null
    }

    const lookup = await viaDirectPool<
      | {
          file: RawFastFile | null
          configRev: ConfigRevision | null
          viewCounted: boolean
        }
      | 'counted'
      | null
    >(
      async (query) => {
        const [row] = await query<
          RawFastFile & {
            __cfgId: string | null
            __cfgXmin: string | null
            __viewCounted: boolean
            id?: string | null
          }
        >(
          `WITH cfg AS (
             SELECT "id", xmin::text AS "xmin"
             FROM "Config" WHERE "key" = 'flare_config'
           ),
           found AS (
             SELECT ${columns}
             FROM "File" f
             WHERE f."urlPath" = $1
             LIMIT 1
           ),
           eligible AS (
             SELECT f."id"
             FROM "File" f
             JOIN found ON found."id" = f."id"
             JOIN cfg ON cfg."id" = $2 AND cfg."xmin" = $3
             WHERE f."visibility" = 'PUBLIC'
               AND COALESCE(f."password", '') = ''
               AND f."path" = $4
               AND (
                 f."uploadOptions"->>'expiresAt' IS NULL
                 OR f."uploadOptions"->>'lastAppliedExpiryEvent' IS NOT NULL
               )
             FOR NO KEY UPDATE OF f SKIP LOCKED
           ),
           sync_off AS MATERIALIZED (
             SELECT set_config('synchronous_commit', 'off', true)
             WHERE EXISTS (SELECT 1 FROM eligible)
           ),
           bumped AS (
             UPDATE "File" t
             SET "views" = LEAST(t."views"::bigint + 1, 2147483647)
             FROM eligible, sync_off
             WHERE t."id" = eligible."id"
             RETURNING t."id"
           )
           SELECT cfg."id" AS "__cfgId",
                  cfg."xmin" AS "__cfgXmin",
                  EXISTS (SELECT 1 FROM bumped) AS "__viewCounted",
                  found.*
           FROM (SELECT 1) AS _
           LEFT JOIN cfg ON true
           LEFT JOIN found ON true`,
          [directPath, cachedRev.id, cachedRev.xmin, hint.filePath]
        )
        const configRev =
          row?.__cfgId && row.__cfgXmin
            ? { id: row.__cfgId, xmin: row.__cfgXmin }
            : null
        if (!row?.id) return { file: null, configRev, viewCounted: false }
        const {
          __cfgId: _cfgId,
          __cfgXmin: _cfgXmin,
          __viewCounted,
          ...file
        } = row
        return {
          file: file as unknown as RawFastFile,
          configRev,
          viewCounted: Boolean(__viewCounted),
        }
      },
      async () => null,
      async (error) => (mayHaveCounted(error) ? 'counted' : null)
    )

    if (!lookup || lookup === 'counted') return lookup
    noteRequestConfigRevision(lookup.configRev)
    if (!lookup.file || !lookup.viewCounted) {
      localRawHints.delete(directPath)
      return null
    }
    if (request.signal.aborted) return new Response(null, { status: 204 })

    const rawFile =
      lookup.file.isPaste && lookup.file.mimeType === 'text/plain'
        ? { ...lookup.file, mimeType: 'text/plain; charset=utf-8' }
        : lookup.file

    setAuditTarget({ type: 'file', id: rawFile.id, name: rawFile.name })

    const storage = await getStorageProvider()
    if (
      !storage.localPath ||
      storage.localPath(rawFile.path) !== hint.fullPath
    ) {
      localRawHints.delete(directPath)
      fallbackFile = rawFile
    } else {
      const cacheControl = cacheHeaders(rawFile, delivery.publicCache)
      const isText = showsText(rawFile, delivery)
      const guard: Record<string, string> = {
        ...(delivery.sandbox ? { 'Content-Security-Policy': 'sandbox' } : {}),
        'X-Content-Type-Options': 'nosniff',
        ...(isText ? { Vary: 'Accept-Encoding' } : {}),
      }
      const etag = entityTag(rawFile, size)
      const known = knownTag(request, etag)
      if (known) {
        response = new Response(null, {
          status: 304,
          headers: { ...guard, ...cacheControl, ETag: known },
        })
      } else {
        const packs = isText && worthCompressing(size) && acceptsGzip
        if (packs) {
          const room = reserveSizedBody(size)
          if (!cachedGzip || room === null) {
            room?.release()
            fallbackFile = rawFile
          } else {
            const headers = new Headers({
              'Content-Type': sentType(rawFile),
              'Content-Disposition': contentDisposition(
                rawFile.name,
                delivery.disposition
              ),
              ...guard,
              ...delivery.headers,
              ...cacheControl,
              ...(etag && { ETag: `W/${etag}` }),
              'Content-Encoding': 'gzip',
              'Content-Length': String(cachedGzip.byteLength),
            })
            room.holdUntilSent()
            response = new Response(cachedGzip, { status: 200, headers })
          }
        } else if (!cachedRaw) {
          fallbackFile = rawFile
        } else {
          const headers = new Headers({
            'Content-Type': sentType(rawFile),
            'Content-Disposition': contentDisposition(
              rawFile.name,
              delivery.disposition
            ),
            ...guard,
            ...delivery.headers,
            ...cacheControl,
            ...(etag && { ETag: etag }),
            'Accept-Ranges': 'bytes',
            'Content-Length': String(size),
          })
          response = new Response(cachedRaw, { status: 200, headers })
        }
      }
    }
  } finally {
    prepare?.dispose()
    release()
  }
  if (response) return response
  if (fallbackFile) {
    return serveFile(request, fallbackFile, { ...delivery, count: undefined })
  }
  return null
}

type PackedBytes = Awaited<ReturnType<typeof gzipBytes>>

type GzipCacheEntry = {
  ino: number
  size: number
  mtimeMs: number
  ctimeMs: number
  mode: number
  packed: PackedBytes
}

const gzipCache = new Map<string, GzipCacheEntry>()
let gzipCacheBytes = 0
const rawCache = new Map<string, GzipCacheEntry>()
let rawCacheBytes = 0

function gzipCacheGet(
  fullPath: string,
  stats: Pick<GzipCacheEntry, 'ino' | 'size' | 'mtimeMs' | 'ctimeMs' | 'mode'>
): PackedBytes | null {
  const entry = gzipCache.get(fullPath)
  if (!entry) return null
  if (
    entry.ino !== stats.ino ||
    entry.size !== stats.size ||
    entry.mtimeMs !== stats.mtimeMs ||
    entry.ctimeMs !== stats.ctimeMs ||
    entry.mode !== stats.mode
  ) {
    gzipCache.delete(fullPath)
    gzipCacheBytes -= entry.packed.byteLength
    return null
  }
  gzipCache.delete(fullPath)
  gzipCache.set(fullPath, entry)
  return entry.packed
}

function gzipCacheSet(
  fullPath: string,
  stats: Pick<GzipCacheEntry, 'ino' | 'size' | 'mtimeMs' | 'ctimeMs' | 'mode'>,
  packed: PackedBytes
) {
  const bytes = packed.byteLength
  if (bytes > GZIP_CACHE_MAX_BYTES) return
  const existing = gzipCache.get(fullPath)
  if (existing) {
    gzipCache.delete(fullPath)
    gzipCacheBytes -= existing.packed.byteLength
  }
  while (gzipCacheBytes + bytes > GZIP_CACHE_MAX_BYTES && gzipCache.size > 0) {
    const oldest = gzipCache.entries().next().value
    if (!oldest) break
    gzipCache.delete(oldest[0])
    gzipCacheBytes -= oldest[1].packed.byteLength
  }
  gzipCache.set(fullPath, {
    ino: stats.ino,
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    mode: stats.mode,
    packed,
  })
  gzipCacheBytes += bytes
}

function rawCacheGet(
  fullPath: string,
  stats: Pick<GzipCacheEntry, 'ino' | 'size' | 'mtimeMs' | 'ctimeMs' | 'mode'>
): PackedBytes | null {
  const entry = rawCache.get(fullPath)
  if (!entry) return null
  if (
    entry.ino !== stats.ino ||
    entry.size !== stats.size ||
    entry.mtimeMs !== stats.mtimeMs ||
    entry.ctimeMs !== stats.ctimeMs ||
    entry.mode !== stats.mode
  ) {
    rawCache.delete(fullPath)
    rawCacheBytes -= entry.packed.byteLength
    return null
  }
  rawCache.delete(fullPath)
  rawCache.set(fullPath, entry)
  return entry.packed
}

function rawCacheSet(
  fullPath: string,
  stats: Pick<GzipCacheEntry, 'ino' | 'size' | 'mtimeMs' | 'ctimeMs' | 'mode'>,
  packed: PackedBytes
) {
  const bytes = packed.byteLength
  if (bytes > RAW_CACHE_MAX_BYTES) return
  const existing = rawCache.get(fullPath)
  if (existing) {
    rawCache.delete(fullPath)
    rawCacheBytes -= existing.packed.byteLength
  }
  while (rawCacheBytes + bytes > RAW_CACHE_MAX_BYTES && rawCache.size > 0) {
    const oldest = rawCache.entries().next().value
    if (!oldest) break
    rawCache.delete(oldest[0])
    rawCacheBytes -= oldest[1].packed.byteLength
  }
  rawCache.set(fullPath, {
    ino: stats.ino,
    size: stats.size,
    mtimeMs: stats.mtimeMs,
    ctimeMs: stats.ctimeMs,
    mode: stats.mode,
    packed,
  })
  rawCacheBytes += bytes
}

async function readHandleBytes(
  handle: FileHandle,
  size: number,
  signal: AbortSignal
): Promise<{ bytes: PackedBytes; complete: boolean }> {
  const buffer = Buffer.allocUnsafe(size)
  let offset = 0
  try {
    while (offset < size) {
      signal.throwIfAborted()
      const reading = handle.read(buffer, offset, size - offset, offset)
      reading.catch(() => {})
      const { bytesRead } = await untilAborted(reading, signal)
      if (bytesRead === 0) break
      offset += bytesRead
    }
  } finally {
    if (signal.aborted) void handle.close().catch(() => {})
    else await handle.close().catch(() => {})
  }
  signal.throwIfAborted()
  const bytes = offset === size ? buffer : buffer.subarray(0, offset)
  return { bytes, complete: offset === size }
}

function checkLocalFile(fullPath: string, signal: AbortSignal): Promise<void> {
  const checking = open(fullPath, 'r').then((handle) => handle.close())
  checking.catch(() => {})
  return untilAborted(checking, signal)
}

async function readHandleAndGzip(
  handle: FileHandle,
  size: number,
  signal: AbortSignal
): Promise<{ packed: PackedBytes; complete: boolean }> {
  const buffer = Buffer.allocUnsafe(size)
  let offset = 0
  try {
    while (offset < size) {
      signal.throwIfAborted()
      const reading = handle.read(buffer, offset, size - offset, offset)
      reading.catch(() => {})
      const { bytesRead } = await untilAborted(reading, signal)
      if (bytesRead === 0) break
      offset += bytesRead
    }
  } finally {
    if (signal.aborted) void handle.close().catch(() => {})
    else await handle.close().catch(() => {})
  }
  signal.throwIfAborted()
  const bytes = offset === size ? buffer : buffer.subarray(0, offset)
  return {
    packed: await gzipBytes(bytes),
    complete: offset === size,
  }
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
function requestedRange(request: Request, etag: string | null, size: number) {
  const ifRange = request.headers.get('if-range')
  if (ifRange !== null && ifRange.trim() !== etag) return null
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
  const isText = showsText(file, delivery)
  const guard: Record<string, string> = {
    ...(delivery.sandbox ? { 'Content-Security-Policy': 'sandbox' } : {}),
    'X-Content-Type-Options': 'nosniff',
    ...(isText ? { Vary: 'Accept-Encoding' } : {}),
  }
  const { name } = file
  let prepare: ReturnType<typeof createPrepareScope> | undefined
  const boundedSignal = () =>
    (prepare ??= createPrepareScope(request, delivery.prepareTimeoutMs)).signal
  try {
    const storage = await getStorageProvider()
    if (delivery.signedRedirect) {
      const url = await storage.getDownloadUrl(file.path, name, sentType(file))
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
      'Content-Type': sentType(file),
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
      const range = requestedRange(request, etag, size)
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

    if (
      sendsStreamsWithoutLength() &&
      storage.localPath &&
      delivery.disposition
    ) {
      const localPath = storage.localPath.bind(storage)
      try {
        const signal = boundedSignal()
        const fullPath = localPath(file.path)
        const stating = stat(fullPath)
        stating.catch(() => {})
        const stats = await untilAborted(stating, signal)
        const { size } = stats
        const etag = entityTag(file, size)
        const known = knownTag(request, etag)
        if (known) {
          await countDelivery(request, file, delivery, signal)
          return notModified(known)
        }
        // HTTP defines ranges for GET only; HEAD was answered above.
        const range =
          request.method === 'POST' ? null : requestedRange(request, etag, size)
        if (range === 'unsatisfiable') {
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
        // Invalid headers throw here, before a view or download is counted.
        const headers = new Headers({
          ...contentHeaders,
          ...(etag && { ETag: etag }),
          'Accept-Ranges': 'bytes',
          ...(range && {
            'Content-Range': `bytes ${range.start}-${range.end}/${size}`,
          }),
          'Content-Length': String(length),
        })
        const packs =
          isText &&
          !request.headers.has('range') &&
          worthCompressing(size) &&
          acceptsEncoding(request.headers.get('accept-encoding'), 'gzip')
        const room = packs ? reserveSizedBody(size) : null
        if (packs && room !== null) {
          let held = false
          try {
            const cacheable = file.visibility === 'PUBLIC' && !file.password
            const cached = cacheable ? gzipCacheGet(fullPath, stats) : null
            if (cached) {
              await countDelivery(request, file, delivery, signal)
              if (request.signal.aborted)
                return new Response(null, { status: 204 })
              headers.set('Content-Encoding', 'gzip')
              headers.set('Content-Length', String(cached.byteLength))
              headers.delete('Accept-Ranges')
              const tag = headers.get('etag')
              if (tag) headers.set('ETag', `W/${tag}`)
              room.holdUntilSent()
              held = true
              return new Response(cached, { status: 200, headers })
            }
            const opening = open(fullPath, 'r')
            let handle: FileHandle
            try {
              handle = await untilAborted(opening, signal)
            } catch (error) {
              void opening.then((h) => h.close()).catch(() => {})
              throw error
            }
            const [{ packed, complete }] = await Promise.all([
              readHandleAndGzip(handle, size, signal),
              countDelivery(request, file, delivery, signal),
            ])
            if (request.signal.aborted)
              return new Response(null, { status: 204 })
            if (cacheable && complete) {
              gzipCacheSet(fullPath, stats, packed)
              rememberLocalRawHint(delivery.hintUrlPath, file.path, fullPath)
            }
            headers.set('Content-Encoding', 'gzip')
            headers.set('Content-Length', String(packed.byteLength))
            headers.delete('Accept-Ranges')
            const tag = headers.get('etag')
            if (tag) headers.set('ETag', `W/${tag}`)
            room.holdUntilSent()
            held = true
            return new Response(packed, { status: 200, headers })
          } finally {
            if (!held) room.release()
          }
        }
        const rawCacheable =
          !range &&
          size > 0 &&
          size <= RAW_CACHE_FILE_MAX_BYTES &&
          file.visibility === 'PUBLIC' &&
          !file.password
        if (rawCacheable) {
          const cachedRaw = rawCacheGet(fullPath, stats)
          if (cachedRaw) {
            await countDelivery(request, file, delivery, signal)
            if (delivery.count) {
              const restating = stat(fullPath)
              restating.catch(() => {})
              await untilAborted(restating, signal)
            }
            if (request.signal.aborted)
              return new Response(null, { status: 204 })
            return new Response(cachedRaw, { status: 200, headers })
          }
          const opening = open(fullPath, 'r')
          let handle: FileHandle
          try {
            handle = await untilAborted(opening, signal)
          } catch (error) {
            void opening.then((h) => h.close()).catch(() => {})
            throw error
          }
          const [{ bytes, complete }] = await Promise.all([
            readHandleBytes(handle, size, signal),
            countDelivery(request, file, delivery, signal),
          ])
          if (delivery.count) {
            const restating = stat(fullPath)
            restating.catch(() => {})
            await untilAborted(restating, signal)
          }
          if (request.signal.aborted) return new Response(null, { status: 204 })
          if (complete) {
            rawCacheSet(fullPath, stats, bytes)
            rememberLocalRawHint(delivery.hintUrlPath, file.path, fullPath)
          }
          return new Response(bytes, { status: 200, headers })
        }
        await checkLocalFile(fullPath, signal)
        await countDelivery(request, file, delivery, signal)
        if (delivery.count) {
          const restating = stat(fullPath)
          restating.catch(() => {})
          await untilAborted(restating, signal)
        }
        if (request.signal.aborted) return new Response(null, { status: 204 })
        const bunFile = Bun.file(fullPath)
        const body = range ? bunFile.slice(range.start, range.end + 1) : bunFile
        return new Response(body, { status: range ? 206 : 200, headers })
      } finally {
        release()
      }
    }

    const opened = await openOrRelease(release, () =>
      openObject(storage, file.path, request)
    )
    let size: number
    let etag: string | null
    let range: ReturnType<typeof parseByteRange>
    try {
      size =
        opened?.size ?? (await storage.getFileSize(file.path, boundedSignal()))
      etag = entityTag(file, size)
      // HTTP defines ranges for GET only; HEAD was answered above.
      range =
        request.method === 'POST' ? null : requestedRange(request, etag, size)
    } catch (error) {
      release()
      throw error
    }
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
        isText,
        boundedSignal(),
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
        isText,
        boundedSignal(),
        release,
        room
      )
    return await respond(request, file, delivery, body, init, release)
  } catch (error) {
    if (request.signal.aborted) return new Response(null, { status: 204 })
    if (!isMissingObject(error)) throw error
    logger.error('File serve error:', error)
    return refusals.content.missing()
  } finally {
    prepare?.dispose()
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
  isText: boolean,
  body: Blob | ArrayBuffer,
  init: ResponseInit & { headers: Headers }
): Promise<Response> {
  const { headers } = init
  const length = Number(headers.get('content-length'))
  const packs =
    isText &&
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
  isText: boolean,
  signal: AbortSignal,
  release: () => void
): Promise<Response> {
  try {
    // Invalid headers throw here, before a view or download is counted.
    const headers = new Headers(init.headers)
    // Bun opens the file only after this returns. One that can't be opened
    // fails before its view or download is counted, and one deleted while it
    // was counted answers 404 rather than Bun's error.
    await local.check(signal)
    await countDelivery(request, file, delivery, signal)
    if (delivery.count) await local.check(signal)
    if (request.signal.aborted) return new Response(null, { status: 204 })
    return await bytesResponse(request, isText, local.body, {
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
  isText: boolean,
  signal: AbortSignal,
  release: () => void,
  room: SizedBodyReservation
): Promise<Response> {
  let streamed = false
  let held = false
  try {
    const headers = new Headers(init.headers)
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
    const response = await bytesResponse(request, isText, bytes, {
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
