import type { Prisma } from '@prisma/client'

import { setAuditTarget } from '@/lib/audit'
import { prisma } from '@/lib/database/prisma'
import { checkFileAccess } from '@/lib/files/access'
import { type DeliveredFile, findFile, serveFile } from '@/lib/files/delivery'
import { fitDisk, folderNamer } from '@/lib/files/export-entry-names'
import { accountFilesWhere } from '@/lib/files/manage'
import { sanitizeDisplayName } from '@/lib/security/paths'

import type { AgentPrincipal } from './auth'
import { listLine } from './download-command'
import { instanceOrigin } from './origin'
import {
  folderPaths,
  moderatedDetails,
  moderatedSelect,
  ownDetails,
  ownSelect,
} from './tools/details'
import { listConditions } from './tools/selection'
import { sizeBytes } from './tools/shared'
import {
  type FileSet,
  TRANSFER_PATH,
  type TransferMode,
  keepTransfer,
  modeOf,
  setOf,
} from './transfer'
import { type Transfer, holder, notFound, refused } from './transfer-http'
import { wantsLine } from './upload-command'

/** The account whose files a download URL may send: the owner's own, or the moderated one. */
export const fileOwner = (transfer: Transfer, mode: TransferMode) =>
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

/** Send one file of the account a URL reaches, whole or in ranges. */
async function deliver(
  request: Request,
  principal: AgentPrincipal,
  transfer: Transfer,
  mode: TransferMode,
  fileId: string
): Promise<Response> {
  const file: DeliveredFile | null = await findFile(
    { id: fileId },
    deliveredFields
  )
  if (!file) return notFound()
  // The link was made for one account's files and opens no one else's.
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
  if (response.status === 404) return notFound()
  response.headers.set('Cache-Control', 'no-store')
  return response
}

/** The one file a `download` link was made for, for as long as the link lasts. */
export async function sendFile(request: Request, transfer: Transfer) {
  const mode = modeOf(transfer)
  if (!mode) return refused()
  const principal = await holder(transfer, 'read_file', mode)
  if (!principal) return refused()
  return transfer.fileId
    ? deliver(request, principal, transfer, mode, transfer.fileId)
    : notFound()
}

/** The files a set holds now, among those of the account it was made for. */
export async function setConditions(
  accountId: string,
  set: FileSet
): Promise<Prisma.FileWhereInput> {
  if ('ids' in set) return { userId: accountId, id: { in: set.ids } }
  if ('listing' in set) return accountFilesWhere(accountId, set.listing)
  const found = await listConditions(accountId, set.list, set.seen)
  return found?.where ?? { id: { in: [] } }
}

/** A `download-set` URL in use, or null when it may no longer be used. */
async function openSet(transfer: Transfer) {
  const mode = modeOf(transfer)
  const set = setOf(transfer)
  const principal =
    mode && set && (await holder(transfer, 'create_download_url', mode))
  if (!principal) return null
  await keepTransfer(transfer)
  return {
    mode,
    principal,
    where: await setConditions(fileOwner(transfer, mode), set),
  }
}

/** One file of the set a URL was made for, if the set still holds it. */
export async function sendSetFile(
  request: Request,
  transfer: Transfer,
  fileId: string
) {
  const open = await openSet(transfer)
  if (!open) return refused()
  const found = await prisma.file.findFirst({
    where: { AND: [open.where, { id: fileId }] },
    select: { id: true },
  })
  return found
    ? deliver(request, open.principal, transfer, open.mode, found.id)
    : notFound()
}

/** Rows read from the database at a time, so no list is held in memory whole. */
const PAGE = 500

/** Every file a condition finds, a page at a time, in an order that lasts. */
async function* pages<Row extends { id: string }>(
  where: Prisma.FileWhereInput,
  read: (query: {
    where: Prisma.FileWhereInput
    orderBy: { id: 'asc' }
    take: number
  }) => Promise<Row[]>
): AsyncGenerator<Row[]> {
  let after: string | undefined
  for (;;) {
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each page starts after the last one
    const rows = await read({
      where: after ? { AND: [where, { id: { gt: after } }] } : where,
      // IDs grow with time, so the oldest copy of a repeated name keeps it.
      orderBy: { id: 'asc' },
      take: PAGE,
    })
    if (rows.length) yield rows
    if (rows.length < PAGE) return
    after = rows[rows.length - 1].id
  }
}

/** Text made as it is read, so a slow reader slows the queries behind it. */
function textStream(chunks: AsyncGenerator<string>) {
  const encoder = new TextEncoder()
  return new ReadableStream<Uint8Array>({
    async pull(controller) {
      try {
        const { done, value } = await chunks.next()
        if (done) controller.close()
        else controller.enqueue(encoder.encode(value))
      } catch (error) {
        controller.error(error)
      }
    },
    async cancel() {
      await chunks.return(undefined)
    },
  })
}

/**
 * The files of a set: as JSON Lines, one file each with everything Flare
 * records about it, or, for the command that saves them, as the lines it
 * reads (`listLine`). Paths are the account's own folders and names, made
 * safe for any computer, and short enough. A file named like one of the
 * folders is numbered, as a second file of one name is: a disk has room for
 * one of them.
 */
export async function listSet(
  request: Request,
  transfer: Transfer,
  secret: string
) {
  const open = await openSet(transfer)
  if (!open) return refused()
  const { mode, where } = open
  const origin = instanceOrigin(request)
  const lines = wantsLine(request)
  const withText = new URL(request.url).searchParams.get('ocr_text') === '1'
  const own = mode.as === 'owner'
  const folders: ReadonlyMap<string, string> = own
    ? await folderPaths(transfer.userId)
    : new Map()
  const safeFolders = new Map(
    [...folders].map(([id, path]) => [
      id,
      path
        .split('/')
        .filter(Boolean)
        .map((name) => fitDisk(sanitizeDisplayName(name)))
        .join('/'),
    ])
  )
  const place = folderNamer(safeFolders.values(), fitDisk)
  const pathOf = (name: string, folderId?: string | null) =>
    place((folderId && safeFolders.get(folderId)) || '', name)

  async function* named() {
    const read = pages(where, (query) =>
      prisma.file.findMany({
        ...query,
        select: {
          id: true,
          name: true,
          folderId: true,
          size: true,
          uploadedAt: true,
        },
      })
    )
    // Blank lines are skipped: one keeps the list off a proxy's last line.
    yield '\n'
    for await (const files of read)
      yield files
        .map(({ id, name, folderId, size, uploadedAt }) =>
          listLine({
            id,
            bytes: sizeBytes(size),
            uploadedAt,
            path: pathOf(name, folderId),
          })
        )
        .join('')
    yield 'end\n'
  }

  async function* detailed() {
    const url = `${origin}${TRANSFER_PATH}/${secret}`
    const row = (
      details: Awaited<ReturnType<typeof ownDetails>>[number],
      file: { name: string; folderId?: string | null; ocrText: string | null }
    ) =>
      `${JSON.stringify({
        ...details,
        // The one address that needs no sign-in.
        raw_url: undefined,
        download_url: `${url}/files/${details.id}`,
        path: pathOf(file.name, file.folderId),
        ...(withText && file.ocrText && { ocr_text: file.ocrText }),
      })}\n`
    if (own)
      for await (const files of pages(where, (query) =>
        prisma.file.findMany({ ...query, select: ownSelect })
      )) {
        const details = await ownDetails(files, folders, origin)
        yield files.map((file, index) => row(details[index], file)).join('')
      }
    else
      for await (const files of pages(where, (query) =>
        prisma.file.findMany({ ...query, select: moderatedSelect })
      ))
        yield files
          .map((file) => row(moderatedDetails(file, origin), file))
          .join('')
  }

  return new Response(textStream(lines ? named() : detailed()), {
    headers: {
      'Content-Type': lines
        ? 'text/plain; charset=utf-8'
        : 'application/x-ndjson; charset=utf-8',
    },
  })
}
