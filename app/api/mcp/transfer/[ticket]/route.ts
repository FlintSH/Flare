import { archiveRoutes } from '@/lib/archives/http'
import {
  readArchiveEntry,
  readSharedArchiveEntry,
} from '@/lib/archives/service'
import { setAuditTarget } from '@/lib/audit'
import { findFile } from '@/lib/files/delivery'
import { HttpError } from '@/lib/http/errors'
import { apiResponse } from '@/lib/http/response'
import type { RouteContract } from '@/lib/http/route'
import { fileOwner, listSet, sendFile } from '@/lib/mcp/download-url'
import { archiveActor, moderatorArchiveAccess } from '@/lib/mcp/publish-check'
import { ToolError } from '@/lib/mcp/tool'
import {
  type TransferKind,
  claimExport,
  endExport,
  entryOf,
  findTransfer,
  modeOf,
  releaseExport,
  secretTool,
  takeSecret,
} from '@/lib/mcp/transfer'
import {
  type Transfer,
  holder,
  notFound,
  refused,
  transferRoutes,
  whileOn,
} from '@/lib/mcp/transfer-http'
import { wantsLine } from '@/lib/mcp/upload-command'
import { receiveWhole, uploadUrlRoute } from '@/lib/mcp/upload-url'
import { exportAccountData } from '@/lib/users/export'

export const runtime = 'nodejs'
export const dynamic = 'force-dynamic'

type Context = { params: Promise<{ ticket: string }> }

const ROUTE = '/api/mcp/transfer/[ticket]'

/**
 * One entry of an archive among the account's files, through the reader the
 * library's own archive browser uses. The row names the archive and the
 * entry; the request adds only a `Range`.
 */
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
  if (!file || !entry) return notFound()
  if (file.userId !== fileOwner(transfer, mode)) return refused()
  setAuditTarget({ type: 'file', id: file.id, name: file.name })
  let response: Response
  try {
    // Not a visit either: the reader counts nothing and asks for no session.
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
      if (!access) return notFound()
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
    // The archive, or the entry in it, is no longer there.
    if (error instanceof HttpError && error.status === 404) return notFound()
    throw error
  }
  response.headers.set('Cache-Control', 'no-store')
  return response
}

/**
 * `body` once its first bytes have arrived, so an export that fails before
 * any byte is sent fails here, and not inside an answer already under way.
 * `ended` runs once, when the body has been read to its end, broke off, or
 * was given up on.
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

/**
 * The account's data export, once. The row says whose export it is, and
 * nothing in the request can change what is exported.
 */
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
  // HEAD is answered with GET's headers and no body. Asking what is here
  // takes nothing: the URL is still to be used, unless a download has it.
  // The ZIP is made as it is sent, so its length is not known ahead.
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
    // Not a byte was sent: give the URL back, so the same command can be run
    // again until it expires.
    await releaseExport(transfer.id, claimedAt)
    // An account deleted this instant answers like a URL that went with it.
    if (error instanceof HttpError && error.status === 404) return notFound()
    throw error
  }
}

/**
 * A new token, signing secret or tool file, once. Asking what is here with
 * HEAD takes nothing.
 */
async function sendSecret(request: Request, transfer: Transfer) {
  const principal = await holder(transfer, secretTool(transfer))
  if (!principal) return refused()
  if (request.method === 'HEAD') return new Response(null)
  const secret = await takeSecret(transfer)
  if (!secret) return notFound()
  return new Response(secret.content, {
    headers: {
      'Content-Type': `${secret.contentType}; charset=utf-8`,
      'Content-Disposition': `attachment; filename="${secret.filename}"`,
    },
  })
}

/**
 * What a `GET` handler is given: the row its URL names, already looked for.
 * The audit names a request before its handler runs, and it is the row that
 * says what a download is. A failure to read the row is kept and thrown
 * inside the handler, where it is answered and recorded like any other.
 */
type Sought =
  { secret: string; transfer: Transfer | null } | { failure: unknown }

/** A `GET` for one kind of URL, recorded under that kind's own action. */
const sending = (
  kind: TransferKind,
  send: (
    request: Request,
    transfer: Transfer,
    secret: string
  ) => Promise<Response>,
  contract: Partial<RouteContract> = {}
) =>
  transferRoutes(ROUTE, {
    ...contract,
    audit: { action: `mcp.transfer.${kind}` },
  })<Sought>(async (request, sought) => {
    if ('failure' in sought) throw sought.failure
    return sought.transfer
      ? send(request, sought.transfer, sought.secret)
      : notFound()
  })

/** What a `GET` serves, by the kind of the URL. */
const downloads = {
  download: sending('download', sendFile),
  // The reader's own failures answer as the archive routes answer them.
  'archive-entry': sending('archive-entry', sendEntry, {
    translate: archiveRoutes.translate,
  }),
  'download-set': sending('download-set', listSet),
  export: sending('export', sendExport),
  secret: sending('secret', sendSecret),
}

const isDownload = (kind: string): kind is keyof typeof downloads =>
  Object.hasOwn(downloads, kind)

export const GET = whileOn(async (request, { params }: Context) => {
  const { ticket } = await params
  const sought: Sought = await findTransfer(
    ticket,
    Object.keys(downloads) as TransferKind[]
  ).then(
    (transfer) => ({ secret: ticket, transfer }),
    (failure: unknown) => ({ failure })
  )
  const kind = 'transfer' in sought ? sought.transfer?.kind : undefined
  // A URL that names nothing is recorded as the plain download it asked for.
  return downloads[kind && isDownload(kind) ? kind : 'download'](
    request,
    sought
  )
})

/** One file, whole, as a multipart form: the `curl` command `create_upload_url` returns. */
export const POST = uploadUrlRoute(
  ROUTE,
  { action: 'mcp.transfer.upload' },
  async (request, url) => {
    const file = await receiveWhole(request, url)
    // `curl` prints the new file itself, as it did before uploads had steps.
    return wantsLine(request) ? { done: true, file } : apiResponse(file)
  }
)
