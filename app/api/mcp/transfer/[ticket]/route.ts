import type { Prisma } from '@prisma/client'

import { archiveRoutes } from '@/lib/archives/http'
import {
  readArchiveEntry,
  readSharedArchiveEntry,
} from '@/lib/archives/service'
import { setAuditAction, setAuditOutcome, setAuditTarget } from '@/lib/audit'
import { checkFileAccess } from '@/lib/files/access'
import { type DeliveredFile, findFile, serveFile } from '@/lib/files/delivery'
import { HttpError } from '@/lib/http/errors'
import { apiResponse } from '@/lib/http/response'
import { routes } from '@/lib/http/route'
import { type AgentPrincipal, credentialPrincipal } from '@/lib/mcp/auth'
import {
  TOOL_CATALOG,
  type ToolName,
  moderationAllowed,
  toolAllowed,
} from '@/lib/mcp/catalog'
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
  claimExport,
  claimUpload,
  consumeUpload,
  endExport,
  entryOf,
  findTransfer,
  modeOf,
  releaseExport,
  releaseUpload,
  uploadOf,
} from '@/lib/mcp/transfer'
import { whileOn } from '@/lib/oauth/http'
import { uploadLimiter } from '@/lib/security/rate-limit'
import { directUpload } from '@/lib/uploads/direct'
import { uploadRoutes } from '@/lib/uploads/http'
import { exportAccountData } from '@/lib/users/export'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ ticket: string }> }
type Transfer = NonNullable<Awaited<ReturnType<typeof findTransfer>>>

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
 * `body` once its first bytes have arrived, so an export that fails before
 * any byte is sent is answered as a failure. `ended` runs once, however the
 * body ends.
 */
async function begun(
  body: ReadableStream<Uint8Array>,
  ended: () => Promise<void>
): Promise<ReadableStream<Uint8Array>> {
  const reader = body.getReader()
  const opening = await reader.read()
  if (opening.done) throw new Error('The export ended before it sent anything')
  let first: Uint8Array | undefined = opening.value
  let over = false
  const end = async () => {
    if (over) return
    over = true
    await ended()
  }
  // Read only as it is asked for, so a slow download still slows the export.
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      if (first) {
        controller.enqueue(first)
        first = undefined
        return
      }
      try {
        const next = await reader.read()
        if (!next.done) return controller.enqueue(next.value)
        await end()
        controller.close()
      } catch (error) {
        await end()
        controller.error(error)
      }
    },
    async cancel(reason) {
      await end()
      await reader.cancel(reason)
    },
  })
}

/** The account's data export, once. */
async function sendExport(request: Request, transfer: Transfer) {
  const principal = await holder(transfer, 'export_account')
  if (!principal) return refused()
  setAuditTarget({
    type: 'user',
    id: principal.user.id,
    name: principal.name ?? undefined,
  })
  const headers = { 'Content-Type': 'application/zip' }
  const inUse = () =>
    new HttpError(
      409,
      'This export URL is in use by another download, or was already used. If that download fails before it starts the URL can be used again; otherwise call export_account for a new one.'
    )
  // HEAD uses nothing up. The ZIP is made as it is sent, so its length is
  // not known ahead.
  if (request.method === 'HEAD') {
    if (transfer.claimedAt) throw inUse()
    return new Response(null, {
      headers: { ...headers, 'Transfer-Encoding': 'chunked' },
    })
  }
  // One request gets the URL, even of two that arrive together.
  const claimedAt = new Date()
  if (!(await claimExport(transfer.id, claimedAt))) throw inUse()
  try {
    const { filename, body } = await exportAccountData(principal.user.id, {
      signal: request.signal,
    })
    // From its first byte the URL is used up; it goes when the download ends.
    const sent = await begun(body, () => endExport(transfer.id, claimedAt))
    return new Response(sent, {
      headers: {
        ...headers,
        'Content-Disposition': `attachment; filename="${filename}"`,
      },
    })
  } catch (error) {
    // Not a byte was sent: give the URL back until it expires.
    await releaseExport(transfer.id, claimedAt)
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
    async (request, { params }: Context) => {
      const transfer = await findTransfer(
        (await params).ticket,
        Object.keys(downloads) as TransferKind[]
      )
      const send = transfer && downloads[transfer.kind as TransferKind]
      if (!send) return mcpNotFound()
      setAuditAction(`mcp.transfer.${transfer.kind}`)
      return send(request, transfer)
    },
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
  claimedAt?: Date
) {
  const { scopes } = TOOL_CATALOG.create_upload_url
  return async (tx: Prisma.TransactionClient) => {
    if (
      !(await credentialHolds(tx, principal, scopes)) ||
      !(await consumeUpload(tx, transfer.id, claimedAt))
    )
      throw new HttpError(
        403,
        'This upload URL may no longer be used: its connection lost upload access, or the MCP server was turned off.'
      )
  }
}

export const POST = whileOn(
  transfers(
    async (request, { params }: Context) => {
      const transfer = await findTransfer((await params).ticket, 'upload')
      if (!transfer) return mcpNotFound()
      const principal = await holder(transfer, 'create_upload_url')
      if (!principal) return refused()
      // One request gets the URL, even of two that arrive together.
      const claimedAt = new Date()
      if (!(await claimUpload(transfer.id, claimedAt)))
        throw new HttpError(
          409,
          'This upload URL is in use by another upload, or was already used. If that upload fails the URL can be used again; otherwise call create_upload_url for a new one.'
        )
      try {
        try {
          await uploadLimiter.consume(transfer.credential)
        } catch {
          throw new HttpError(429, 'Too many requests', {
            headers: { 'Retry-After': String(uploadLimiter.duration) },
          })
        }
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
        // Nothing was published: give the URL back until it expires.
        await releaseUpload(transfer.id, claimedAt)
        throw error
      }
    },
    {
      ...uploadRoutes,
      audit: { action: 'mcp.transfer.upload', category: 'mcp' },
    }
  )
)
