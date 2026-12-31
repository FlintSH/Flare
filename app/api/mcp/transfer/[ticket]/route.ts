import type { Prisma } from '@prisma/client'

import { archiveRoutes } from '@/lib/archives/http'
import {
  readArchiveEntry,
  readSharedArchiveEntry,
} from '@/lib/archives/service'
import { setAuditAction, setAuditOutcome, setAuditTarget } from '@/lib/audit'
import { checkFileAccess } from '@/lib/files/access'
import { type DeliveredFile, findFile, serveFile } from '@/lib/files/delivery'
import { withFileAdmission } from '@/lib/files/stream-guard'
import { HttpError } from '@/lib/http/errors'
import { mediaType, readForm } from '@/lib/http/request'
import { apiResponse } from '@/lib/http/response'
import { routes } from '@/lib/http/route'
import { type AgentPrincipal, credentialPrincipal } from '@/lib/mcp/auth'
import {
  TOOL_CATALOG,
  type ToolName,
  moderationAllowed,
  toolAllowed,
} from '@/lib/mcp/catalog'
import { finishParts, receivePart, startParts } from '@/lib/mcp/parts'
import {
  archiveActor,
  credentialHolds,
  moderatorArchiveAccess,
} from '@/lib/mcp/publish-check'
import { mcpNotFound } from '@/lib/mcp/settings'
import { ToolError } from '@/lib/mcp/tool'
import {
  type TransferKind,
  type TransferMode,
  claimUpload,
  consumeUpload,
  entryOf,
  findTransfer,
  keepUploaded,
  modeOf,
  releaseUpload,
  uploadOf,
} from '@/lib/mcp/transfer'
import { whileOn } from '@/lib/oauth/http'
import {
  rateLimit,
  requestLimit,
  spendLimit,
  uploadLimiter,
} from '@/lib/security/rate-limit'
import { directUpload } from '@/lib/uploads/direct'
import { uploadRoutes } from '@/lib/uploads/http'
import { exportAccountData } from '@/lib/users/export'

type Context = { params: Promise<{ ticket: string }> }
type Transfer = NonNullable<Awaited<ReturnType<typeof findTransfer>>>

const transferGetLimit = () => requestLimit('mcp-transfer-get', 60, 60)
const transferIpLimit = () => requestLimit('mcp-transfer-ip', 120, 60)

const MAX_EXPORTS_PER_USER = 2
const MAX_EXPORTS_GLOBAL = 4
const activeExports = { total: 0, byUser: new Map<string, number>() }

function acquireExportSlot(userId: string): () => void {
  const userActive = activeExports.byUser.get(userId) ?? 0
  if (userActive >= MAX_EXPORTS_PER_USER)
    throw new HttpError(
      429,
      'An account export is already in progress. Wait for it to finish, then try again.',
      { headers: { 'Retry-After': '10' } }
    )
  if (activeExports.total >= MAX_EXPORTS_GLOBAL)
    throw new HttpError(
      503,
      'Too many account exports are running right now. Try again shortly.',
      { headers: { 'Retry-After': '10' } }
    )
  activeExports.total++
  activeExports.byUser.set(userId, userActive + 1)
  let released = false
  return () => {
    if (released) return
    released = true
    activeExports.total = Math.max(0, activeExports.total - 1)
    const next = (activeExports.byUser.get(userId) ?? 1) - 1
    if (next > 0) activeExports.byUser.set(userId, next)
    else activeExports.byUser.delete(userId)
  }
}

/** Releases an export concurrency slot when the response stream ends, errors, cancels or aborts. */
function trackExportStream(
  source: ReadableStream<Uint8Array>,
  signal: AbortSignal,
  onDone: () => void
): ReadableStream<Uint8Array> {
  let reader: ReadableStreamDefaultReader<Uint8Array> | undefined
  let released = false
  const finish = () => {
    if (released) return
    released = true
    signal.removeEventListener('abort', finish)
    onDone()
  }
  if (signal.aborted) finish()
  else signal.addEventListener('abort', finish, { once: true })
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      reader ??= source.getReader()
      try {
        const { done, value } = await reader.read()
        if (done) {
          finish()
          controller.close()
          return
        }
        controller.enqueue(value)
      } catch (error) {
        finish()
        controller.error(error)
      }
    },
    async cancel(reason) {
      finish()
      await (reader ? reader.cancel(reason) : source.cancel(reason))
    },
  })
}

/** Whether `Content-Type` is `multipart/form-data` with a non-empty `boundary=` parameter. */
function hasMultipartBoundary(request: Request): boolean {
  const header = request.headers.get('content-type')
  if (!header) return false
  const [type, ...params] = header.split(';')
  if (type.trim().toLowerCase() !== 'multipart/form-data') return false
  return params.some((param) => {
    const eq = param.indexOf('=')
    if (eq === -1) return false
    if (param.slice(0, eq).trim().toLowerCase() !== 'boundary') return false
    const value = param.slice(eq + 1).trim()
    const unquoted =
      value.startsWith('"') && value.endsWith('"') && value.length >= 2
        ? value.slice(1, -1).trim()
        : value
    return unquoted.length > 0
  })
}

/**
 * Transfer URLs carry their own secret and are made for curl, so they stay
 * closed to pages on other sites: the default CORS kind opens only the routes
 * named tokens call, and this is not one. No cache or referrer may keep one.
 */
const transfers = routes('/api/mcp/transfer/[ticket]', {
  failure: { message: 'The transfer could not be completed.' },
  headers: { 'Cache-Control': 'no-store', 'Referrer-Policy': 'no-referrer' },
})

/**
 * The one answer for a URL that cannot be used is a 404, whatever the reason;
 * this one is recorded as the refusal it is.
 */
function refused(): Response {
  setAuditOutcome('denied')
  return mcpNotFound()
}

/**
 * Who a transfer was made for, if they may still use the tool it came from in
 * the mode the row records. One mode's standing never passes the other's
 * check, and everything is read as it is now.
 */
async function holder(
  transfer: Transfer,
  tool: ToolName,
  mode: TransferMode = { as: 'owner' }
): Promise<AgentPrincipal | null> {
  const principal = await credentialPrincipal(transfer.credential)
  const allowed = mode.as === 'owner' ? toolAllowed : moderationAllowed
  return principal &&
    principal.user.id === transfer.userId &&
    allowed(tool, principal)
    ? principal
    : null
}

const fileOwner = (transfer: Transfer, mode: TransferMode) =>
  mode.as === 'owner' ? transfer.userId : mode.accountId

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

/** One of the account's files, whole or in ranges, for as long as its link lasts. */
async function sendFile(request: Request, transfer: Transfer) {
  const mode = modeOf(transfer)
  if (!mode) return refused()
  const principal = await holder(transfer, 'read_file', mode)
  if (!principal) return refused()
  const file: DeliveredFile | null = transfer.fileId
    ? await findFile({ id: transfer.fileId }, deliveredFields)
    : null
  if (!file) return mcpNotFound()
  if (file.userId !== fileOwner(transfer, mode)) return refused()
  // A moderator opens it as the delivery rules let a moderator, by role.
  if (mode.as === 'moderator') {
    const access = await checkFileAccess(file, {
      user: { id: principal.user.id, permissions: principal.user.permissions },
    })
    if (!access.allowed || !access.canModerate) return refused()
  }
  setAuditTarget({ type: 'file', id: file.id, name: file.name })
  // Not a visit: nothing is counted, and no session or password is asked.
  const response = await serveFile(request, file, {
    disposition: 'attachment',
    requester: `user:${principal.user.id}`,
  })
  // A stored object that is gone answers like a file that is.
  if (response.status === 404) return mcpNotFound()
  response.headers.set('Cache-Control', 'no-store')
  return response
}

/** One entry of an archive among the account's files. */
async function sendEntry(request: Request, transfer: Transfer) {
  const mode = modeOf(transfer)
  if (!mode) return refused()
  const principal = await holder(transfer, 'read_file', mode)
  if (!principal) return refused()
  const entry = entryOf(transfer)
  const file =
    transfer.fileId && entry
      ? await findFile(
          { id: transfer.fileId },
          { id: true, name: true, userId: true }
        )
      : null
  if (!file || !entry) return mcpNotFound()
  if (file.userId !== fileOwner(transfer, mode)) return refused()
  setAuditTarget({ type: 'file', id: file.id, name: file.name })
  let response: Response
  try {
    if (mode.as === 'owner')
      response = await readArchiveEntry(
        await archiveActor(principal, 'read_file'),
        file.id,
        entry,
        request,
        false
      )
    else {
      // The reader share pages use, with the moderator as the viewer: its
      // checks read the moderator's role, never the owner's.
      const access = await moderatorArchiveAccess(
        principal,
        mode.accountId,
        file.id
      )
      if (!access) return mcpNotFound()
      response = await readSharedArchiveEntry(access, entry, request, {
        inline: false,
        requester: `user:${principal.user.id}`,
      })
    }
  } catch (error) {
    // The credential ended, or the role changed, while the entry was found.
    if (
      error instanceof ToolError ||
      (error instanceof HttpError && [401, 403].includes(error.status))
    )
      return refused()
    if (error instanceof HttpError && error.status === 404) return mcpNotFound()
    // The reader's own failures answer as the archive routes answer them.
    throw archiveRoutes.translate?.(error) ?? error
  }
  response.headers.set('Cache-Control', 'no-store')
  return response
}

/**
 * The account's data export. The row says whose export it is, and nothing in
 * the request can change what is exported.
 */
async function sendExport(request: Request, transfer: Transfer) {
  const principal = await holder(transfer, 'export_account')
  if (!principal) return refused()
  // Flare 3.2 let a URL be used once and kept the used one for up to a day.
  if (transfer.claimedAt) return mcpNotFound()
  setAuditTarget({
    type: 'user',
    id: principal.user.id,
    name: principal.name ?? undefined,
  })
  const headers = { 'Content-Type': 'application/zip' }
  // The ZIP is made as it is sent, so its length is not known ahead.
  if (request.method === 'HEAD')
    return new Response(null, {
      headers: { ...headers, 'Transfer-Encoding': 'chunked' },
    })
  const release = acquireExportSlot(principal.user.id)
  try {
    const { filename, body } = await exportAccountData(principal.user.id, {
      signal: request.signal,
    })
    return new Response(trackExportStream(body, request.signal, release), {
      headers: {
        ...headers,
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    })
  } catch (error) {
    release()
    // An account deleted this instant answers like a URL that went with it.
    if (error instanceof HttpError && error.status === 404) return mcpNotFound()
    throw error
  }
}

/** What a `GET` serves, by the kind of the URL. */
const downloads: Partial<
  Record<
    TransferKind,
    (request: Request, transfer: Transfer) => Promise<Response>
  >
> = { download: sendFile, 'archive-entry': sendEntry, export: sendExport }

export const GET = whileOn(
  transfers(
    (request, { params }: Context) =>
      withFileAdmission(request, async () => {
        await rateLimit(request, transferGetLimit())
        const transfer = await findTransfer(
          (await params).ticket,
          Object.keys(downloads) as TransferKind[]
        )
        const send = transfer && downloads[transfer.kind as TransferKind]
        if (!send) return mcpNotFound()
        setAuditAction(`mcp.transfer.${transfer.kind}`)
        return send(request, transfer)
      }),
    // A URL that names nothing is recorded as the plain download it asked for.
    { audit: { action: 'mcp.transfer.download', category: 'mcp' } }
  )
)

/**
 * The last check on an upload, in the transaction that publishes it: the
 * credential still holds what the URL needs, and the URL is still there.
 *
 * `credentialHolds` locks the credential's row to the commit, so a file is
 * never published after its credential's end has committed. Removing the URL
 * in the same transaction makes it publish one file and no more.
 */
function publishCheck(
  transfer: Transfer,
  principal: AgentPrincipal,
  claimedAt: Date,
  useUp = consumeUpload
) {
  const { scopes } = TOOL_CATALOG.create_upload_url
  return async (tx: Prisma.TransactionClient) => {
    if (
      !(await credentialHolds(tx, principal, scopes)) ||
      !(await useUp(tx, transfer.id, claimedAt))
    )
      throw new HttpError(
        403,
        'This upload URL may no longer be used: its connection lost upload access, or the MCP server was turned off.'
      )
  }
}

/** The URL of an upload, and who it was made for if they may still use it. */
async function uploadHolder(
  { params }: Context,
  kinds: TransferKind | TransferKind[] = 'upload'
) {
  const transfer = await findTransfer((await params).ticket, kinds)
  if (!transfer) return { refusal: mcpNotFound() }
  const principal = await holder(transfer, 'create_upload_url')
  return principal ? { transfer, principal } : { refusal: refused() }
}

const uploadContract = {
  ...uploadRoutes,
  audit: { action: 'mcp.transfer.upload', category: 'mcp' },
}

/**
 * A file sent in parts, for proxies that limit one request: a small form
 * starts it with `filename` and `size`, each `PUT ?part=N` brings one part and
 * a form with `finish` publishes it. The URL answers all of them.
 */
async function controlParts(request: Request, context: Context) {
  const form = await readForm(request, { limit: 16 * 1024 })
  // A client that stopped before it had the answer starts over, so a published
  // file's URL still says that no part is missing and then names the file.
  const { transfer, principal, refusal } = await uploadHolder(context, [
    'upload',
    'uploaded',
  ])
  if (refusal) return refusal
  return apiResponse(
    form.has('finish')
      ? await finishParts(transfer, principal, (claimedAt) =>
          publishCheck(transfer, principal, claimedAt, keepUploaded)
        )
      : await startParts(transfer, principal, form)
  )
}

export const PUT = whileOn(
  transfers(
    async (request, context: Context) => {
      await rateLimit(request, transferIpLimit())
      const { transfer, principal, refusal } = await uploadHolder(context)
      if (refusal) return refusal
      return apiResponse(await receivePart(request, transfer, principal))
    },
    // The start and the end are recorded; a large file has thousands of parts.
    {
      ...uploadContract,
      audit: { ...uploadContract.audit, skipSuccess: true },
    }
  )
)

export const POST = whileOn(
  transfers(async (request, context: Context) => {
    await rateLimit(request, transferIpLimit())
    if (mediaType(request) === 'application/x-www-form-urlencoded')
      return controlParts(request, context)
    const { transfer, principal, refusal } = await uploadHolder(context)
    if (refusal) return refusal
    if (!hasMultipartBoundary(request))
      throw new HttpError(
        400,
        'Content-Type must be multipart/form-data with a boundary.'
      )
    // One request gets the URL, even of two that arrive together.
    const claimedAt = new Date()
    if (!(await claimUpload(transfer.id, claimedAt)))
      throw new HttpError(
        409,
        'This upload URL is in use by another upload, or was already used. If that upload fails the URL can be used again; otherwise call create_upload_url for a new one.'
      )
    try {
      await spendLimit(uploadLimiter, transfer.credential)
      const { options, filename, passwordHash } = uploadOf(transfer)
      // The URL fixed every option when it was made; the form's fields and
      // the request's headers and query are not read.
      return apiResponse(
        await directUpload(request, principal.user, {
          options,
          filename,
          passwordHash,
          authorize: publishCheck(transfer, principal, claimedAt),
        })
      )
    } catch (error) {
      // Nothing was published, or the URL would be gone: give it back, so
      // the same command can be run again until it expires.
      await releaseUpload(transfer, claimedAt)
      throw error
    }
  }, uploadContract)
)

const ALLOW_METHODS = 'GET, HEAD, POST, PUT'

export const OPTIONS = whileOn(
  async () =>
    new Response(null, {
      status: 204,
      headers: {
        Allow: ALLOW_METHODS,
        'Cache-Control': 'no-store',
        'Referrer-Policy': 'no-referrer',
      },
    })
)

const methodNotAllowed = whileOn(
  transfers(
    async () => {
      throw new HttpError(405, 'Method not allowed.', {
        headers: { Allow: ALLOW_METHODS },
      })
    },
    { audit: { action: 'mcp.transfer.request', category: 'mcp' } }
  )
)

export { methodNotAllowed as PATCH, methodNotAllowed as DELETE }
