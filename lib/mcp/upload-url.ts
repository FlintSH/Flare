import type { File, Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'
import * as z from 'zod'

import { setAuditOutcome, setAuditTarget, skipAuditSuccess } from '@/lib/audit'
import { ENSURE_FOLDERS_MAX_DEPTH } from '@/lib/folders/constants'
import { ensureFolderPath } from '@/lib/folders/service'
import { HttpError } from '@/lib/http/errors'
import { parseInput } from '@/lib/http/request'
import { apiResponse } from '@/lib/http/response'
import { type RouteContract, errorResponse } from '@/lib/http/route'
import { hasPermission } from '@/lib/permissions/catalog'
import { getUserAccess } from '@/lib/permissions/server'
import {
  type UploadMetadata,
  assembleChunkUpload,
  chunkUploadEnded,
  forgetChunkUpload,
  getUploadMetadata,
  prepareChunkUpload,
  requireUploadMetadata,
  withUploadLock,
} from '@/lib/uploads/chunks'
import {
  AlreadyStored,
  type FixedUpload,
  directUpload,
} from '@/lib/uploads/direct'
import { uploadDisplayName } from '@/lib/uploads/display-name'
import { uploadRoutes } from '@/lib/uploads/http'
import { uploadLinks } from '@/lib/uploads/links'
import { resolveUploadOptions } from '@/lib/uploads/options'
import { MIN_PART_BYTES, partSizeFor } from '@/lib/uploads/part-size'
import { receiveUploadPart } from '@/lib/uploads/parts'
import { limitAccountUploads } from '@/lib/uploads/rate-limit'

import type { AgentPrincipal } from './auth'
import { TOOL_CATALOG, needsMet } from './catalog'
import { credentialHolds } from './publish-check'
import {
  type UploadTransfer,
  findTransfer,
  keepTransfer,
  recordUpload,
  startUpload,
  storedUpload,
  takeUpload,
  uploadOf,
} from './transfer'
import {
  TRANSFER_HEADERS,
  type Transfer,
  holder,
  notFound,
  transferRoutes,
  whileOn,
} from './transfer-http'
import { lineAnswer, wantsLine } from './upload-command'

type UploadLinks = Awaited<ReturnType<typeof directUpload>> & { id: string }

/** An upload URL in use: its row, what it fixed, and whom it acts for. */
type UploadUrl = {
  transfer: Transfer
  principal: AgentPrincipal
  fixed: UploadTransfer
}

const ANOTHER = 'call create_upload_url for a new one'

/** The refusal of a URL that has taken every file it was made for. */
function usedUp({ fixed }: UploadUrl) {
  const files = fixed.files ?? 1
  return new HttpError(
    409,
    `This upload URL has already taken ${files === 1 ? 'its one file' : `all ${files} files it was made for`}. For more, ${ANOTHER}, with \`files\` set to how many are left.`
  )
}

/** What a sender says of one file, beside its contents. */
type Sent = { key?: string; path?: string }

/** A file's own name and the folders above it, from the path it was sent under. */
function placeOf(path: string) {
  const segments = path
    .split('/')
    .filter((segment) => segment && segment !== '.' && segment !== '..')
  const name = uploadDisplayName(segments.pop() ?? '')
  return { name, folders: segments }
}

/** The folders a file goes into beneath the URL's own, when it keeps them. */
const foldersAbove = ({ fixed }: UploadUrl, path: string | undefined) =>
  fixed.keepFolders && path ? placeOf(path).folders : []

const FOLDER_NEEDS = TOOL_CATALOG.create_upload_url.effects.keep_folders

const mayNotCreateFolders = () =>
  new HttpError(
    403,
    'This connection may no longer create folders, so the folder structure cannot be kept.'
  )

/**
 * The name a file gets, from the path it was sent under unless the URL fixed
 * one. What would keep it out of its folders is refused here, before it is
 * sent; `publishing` creates them.
 */
function nameFor(url: UploadUrl, path: string): string | undefined {
  const above = foldersAbove(url, path)
  if (above.length && !needsMet(FOLDER_NEEDS, url.principal))
    throw mayNotCreateFolders()
  if (above.length > ENSURE_FOLDERS_MAX_DEPTH)
    throw new HttpError(
      400,
      `Folders can be at most ${ENSURE_FOLDERS_MAX_DEPTH} deep.`
    )
  return url.fixed.filename ?? placeOf(path).name ?? undefined
}

/**
 * What the transaction that publishes a file adds for an upload URL.
 *
 * `authorize` is the last check: the server is still on, the credential the
 * URL was made for is still usable and still holds what the URL needs, and
 * the URL still takes a file. The credential is read under a lock that lasts
 * to the commit (see `credentialHolds`): an agent that signed in has its
 * connection's row taken there, and the upload has already taken a named
 * token's row. Disconnecting, revoking or editing either waits for this file
 * or is seen here: a file is never published after its credential's end has
 * committed. The upload reads the account's role again itself.
 *
 * The file is counted in the same transaction, so a URL never publishes more
 * than it was made for. A file its sender names with a `key` is stored once:
 * sending it again, or twice at once, answers the first.
 *
 * The folders above a file are created there too, by a connection that may
 * still do so. An upload that is refused or never finishes leaves none.
 */
function publishing(
  url: UploadUrl,
  sent: Sent
): Required<Pick<FixedUpload, 'authorize' | 'fileInto' | 'published'>> {
  const { transfer, principal } = url
  const { scopes } = TOOL_CATALOG.create_upload_url
  const ended = () =>
    new HttpError(
      403,
      'This upload URL may no longer be used: its connection lost upload access, or the MCP server was turned off.'
    )
  return {
    async authorize(tx) {
      if (!(await credentialHolds(tx, principal, scopes))) throw ended()
      const count = await takeUpload(tx, transfer, sent.key)
      if (count.taken) return
      if ('stored' in count) throw new AlreadyStored(count.stored)
      throw count.reason === 'gone' ? ended() : usedUp(url)
    },
    async fileInto(tx, chosen) {
      const above = foldersAbove(url, sent.path)
      if (!above.length) return chosen
      const access = await getUserAccess(principal.user.id, tx)
      if (
        !(await credentialHolds(tx, principal, FOLDER_NEEDS.scopes)) ||
        !FOLDER_NEEDS.permissions.every((need) => hasPermission(access, need))
      )
        throw mayNotCreateFolders()
      return ensureFolderPath(tx, principal.user.id, chosen, above)
    },
    async published(tx: Prisma.TransactionClient, file) {
      await recordUpload(tx, transfer.id, sent.key, file.id)
    },
  }
}

/** Anything that is the same for the same contents, such as a checksum. */
const sentKey = z.string().trim().min(1).max(200)
const sentPath = z.string().min(1).max(4096)

const digest = (...parts: unknown[]) =>
  createHash('sha256').update(JSON.stringify(parts)).digest('hex')

/** One file of one URL: the same contents under the same path. */
const fileKey = (key: string, path?: string) => digest(key, path)

/** One upload against the account's own limit, as every way to upload counts. */
async function countUpload(principal: AgentPrincipal) {
  const limited = await limitAccountUploads(principal.user.id)
  if (!limited) return
  const wait = limited.headers.get('Retry-After') ?? '60'
  throw new HttpError(
    429,
    `This account may not start more uploads for now. Try again in ${wait} seconds.`,
    { headers: { 'Retry-After': wait } }
  )
}

/** Uploads without a key that are arriving now, by URL, in this process. */
const arriving = new Map<string, number>()

/**
 * Store one file sent whole, as a multipart form. The form's `path` and `key`
 * fields count only when they come before the file. The URL fixed every other
 * option when it was made; the request's headers and query are not read.
 */
export async function receiveWhole(
  request: Request,
  url: UploadUrl
): Promise<UploadLinks> {
  const { transfer, principal, fixed } = url
  // Without a key nothing tells two sendings of one file from two files, so
  // no more are taken at once than the URL has left. This only refuses
  // early: the publishing transaction counts for good.
  let reserved = false
  const arrivals = () => arriving.get(transfer.id) ?? 0
  const reserve = () => {
    if (arrivals() >= transfer.filesLeft)
      throw new HttpError(
        409,
        `This upload URL is in use by another upload. If that upload fails the URL can be used again; otherwise ${ANOTHER}.`
      )
    arriving.set(transfer.id, arrivals() + 1)
    reserved = true
  }
  const sent: Sent = {}
  await keepTransfer(transfer)
  try {
    return await directUpload(request, principal.user, {
      options: fixed.options,
      filename: fixed.filename,
      mimeType: fixed.mimeType,
      passwordHash: fixed.passwordHash,
      ...publishing(url, sent),
      async place(fields) {
        sent.path = sentPath.safeParse(fields.path).data
        const key = sentKey.safeParse(fields.key).data
        if (key) sent.key = fileKey(key, sent.path)
        const stored = await storedUpload(transfer, sent.key)
        if (stored) throw new AlreadyStored(stored)
        if (transfer.filesLeft < 1) throw usedUp(url)
        const filename = sent.path && nameFor(url, sent.path)
        await countUpload(principal)
        if (!key) reserve()
        return { filename: filename || undefined }
      },
    })
  } finally {
    if (reserved) {
      const left = arrivals() - 1
      if (left > 0) arriving.set(transfer.id, left)
      else arriving.delete(transfer.id)
    }
  }
}

/** The fields that name a file sent in parts, the same in every request for it. */
const partsForm = z.object({
  path: sentPath,
  key: sentKey,
  size: z.coerce.number().int().positive().max(Number.MAX_SAFE_INTEGER),
  /** The parts asked for before did not arrive: a proxy may refuse their size. */
  small: z.literal('1').optional(),
})

/** The most a form that names a file may hold; it carries no file. */
export const PARTS_FORM_BYTES = 64 * 1024
/**
 * Parts asked for in one answer; the sender asks again after these. Until a
 * full-size part has arrived it is a few, to find out whether they can.
 */
const PARTS_ASKED = 64
const FIRST_PARTS_ASKED = 4

/** Whether a part of the session's full size got through. The last is smaller. */
const passesParts = (session: UploadMetadata) =>
  Object.values(session.parts ?? {}).some(
    ({ size }) => size === session.partSize
  )

/** What a sender does next: send these parts, or nothing more. */
export type NextStep =
  | {
      done: false
      /** How much of the file has arrived. */
      receivedBytes: number
      partBytes: number
      /** Where each part goes, under the URL's `/parts/`. */
      parts: string[]
    }
  | { done: true; file: UploadLinks }

/** The last step: the file is stored, now or by an earlier request. */
function storedStep(file: File, { principal }: UploadUrl): NextStep {
  setAuditTarget({ type: 'file', id: file.id, name: file.name })
  return { done: true, file: uploadLinks(file, principal.user) }
}

/**
 * Continue a file that arrives in parts: open it the first time it is named,
 * answer which parts to send, and publish it once every part is in. The same
 * form means the same file, so a sender that was cut off asks again and
 * carries on, and asking after the file is stored answers that file.
 */
export async function continueParts(
  form: FormData,
  url: UploadUrl
): Promise<NextStep> {
  const { transfer } = url
  const sent = parseInput(partsForm, Object.fromEntries(form))
  const key = fileKey(sent.key, sent.path)
  setAuditTarget({ type: 'file', name: placeOf(sent.path).name ?? undefined })
  const stored = await storedUpload(transfer, key)
  if (stored) return storedStep(stored, url)
  if (transfer.filesLeft < 1) throw usedUp(url)
  try {
    return await nextStep(url, key, sent)
  } catch (error) {
    // Sent twice at once: the other request stored the file, and dropped its
    // session, while this one was still at it.
    const file =
      error instanceof AlreadyStored
        ? error.file
        : await storedUpload(transfer, key)
    if (file) return storedStep(file, url)
    throw error
  }
}

/**
 * The IDs one file of a URL is sent under: with the usual parts, and with the
 * smallest ones. The same file gets the same two, however often it is started.
 */
const sessionsOf = (transferId: string, key: string) =>
  ['usual', 'smallest'].map((parts) => digest(transferId, key, parts))

/** Refuses a key that already names a file of another size: one key, one file. */
function assertSize({ totalSize }: UploadMetadata, size: number) {
  if (totalSize !== size)
    throw new HttpError(
      409,
      `This \`key\` already names a file of ${totalSize} bytes. Give every file a key of its own, such as a checksum of its contents.`
    )
}

/** The next step of a file that no request had stored when this one came. */
async function nextStep(
  url: UploadUrl,
  key: string,
  { path, size, small }: z.infer<typeof partsForm>
): Promise<NextStep> {
  const { transfer, principal, fixed } = url
  const { user } = principal
  await keepTransfer(transfer)
  // When a file's parts do not get through it starts over with the smallest
  // ones, and a sender that comes back later finds it there.
  const [usual, smallest] = sessionsOf(transfer.id, key)
  let id = smallest
  let session = await getUploadMetadata(id)
  const partSize =
    (small && partSizeFor(size, MIN_PART_BYTES)) || partSizeFor(size)
  if (!session) {
    session = await getUploadMetadata(usual)
    if (session) assertSize(session, size)
    if (small && session && !passesParts(session)) session = null
    else id = usual
  }
  if (!session) {
    if (partSize === null)
      throw new HttpError(
        413,
        'This file is too large to be sent in parts through a transfer URL.'
      )
    const filename = uploadDisplayName(nameFor(url, path) ?? '')
    if (!filename) throw new HttpError(400, 'Invalid filename.')
    await countUpload(principal)
    const open = await prepareChunkUpload(user, {
      filename,
      mimeType: fixed.mimeType ?? 'application/octet-stream',
      size,
      partSize,
      options: await resolveUploadOptions(user, fixed.options),
      passwordHash: fixed.passwordHash ?? null,
      transfer: transfer.id,
    })
    session = await withUploadLock(id, async (tx) => {
      // Started twice at once: the second joins the first.
      const opened = await getUploadMetadata(id, tx)
      if (opened) return opened
      const started = await startUpload(tx, transfer, key, async (other) =>
        (
          await Promise.all(
            sessionsOf(transfer.id, other).map(chunkUploadEnded)
          )
        ).every(Boolean)
      )
      if (!started)
        throw new HttpError(
          409,
          `This upload URL has too many unfinished uploads. Finish them, or ${ANOTHER}.`
        )
      if (started !== true) throw new AlreadyStored(started)
      return open(id)
    })
  }
  session = await requireUploadMetadata(user, id, undefined, transfer.id)
  assertSize(session, size)

  const partBytes = session.partSize ?? size
  const count = Math.ceil(size / partBytes)
  const asked = passesParts(session) ? PARTS_ASKED : FIRST_PARTS_ASKED
  const missing: string[] = []
  let arrived = 0
  for (let part = 1; part <= count; part++) {
    const expected = Math.min(partBytes, size - (part - 1) * partBytes)
    // One of another size was cut short, or cut from a file that changed.
    if (session.parts?.[part]?.size === expected) arrived += expected
    else if (missing.length < asked) missing.push(`${id}/${part}`)
  }
  if (missing.length) {
    // A step of an upload that is recorded when it finishes.
    skipAuditSuccess()
    return {
      done: false,
      receivedBytes: arrived,
      partBytes,
      parts: missing,
    }
  }
  const file = await assembleChunkUpload(user, id, session, {
    parts: Object.entries(session.parts ?? {})
      .map(([part, { etag }]) => ({ PartNumber: Number(part), ETag: etag }))
      .filter(({ PartNumber }) => PartNumber <= count),
    // Read again, as for a file sent whole: a length of time counts from now,
    // and a token's own settings are those it has now.
    options: await resolveUploadOptions(user, fixed.options),
    passwordHash: session.passwordHash,
    byAgent: true,
    ...publishing(url, { key, path }),
  })
  // The key answers for the file from here on. Were the file deleted, its
  // parts would be gone, and sending it again must start from nothing.
  await forgetChunkUpload(id, session)
  return storedStep(file, url)
}

/** Store one part `continueParts` asked for. */
export async function receivePart(
  request: Request,
  { transfer, principal }: UploadUrl,
  session: string,
  part: number
): Promise<void> {
  await keepTransfer(transfer)
  await receiveUploadPart(request, principal.user, session, part, transfer.id)
}

const GONE = `This upload URL has expired or its connection ended: ${ANOTHER}.`

/** What became of a file, or which of its parts to send, as one line. */
const stepLine = (step: NextStep) =>
  step.done
    ? `uploaded ${step.file.pageUrl} ${step.file.id}`
    : ['parts', step.receivedBytes, step.partBytes, ...step.parts].join(' ')

/**
 * A route of an upload URL: it finds the URL and whoever it acts for, and
 * words every answer as its sender asked, as JSON or as one line for the
 * command that sends files. Whatever the reason a URL cannot be used, the
 * answer is the same.
 */
export function uploadUrlRoute<Params extends { ticket: string }>(
  template: string,
  audit: RouteContract['audit'],
  handle: (
    request: Request,
    url: UploadUrl,
    params: Params
  ) => Promise<NextStep | Response>
) {
  const contract = { ...uploadRoutes, audit }
  const gone = (request: Request) =>
    wantsLine(request)
      ? lineAnswer(`failed (${GONE})`, 404, TRANSFER_HEADERS)
      : notFound()
  return whileOn(
    transferRoutes(
      template,
      contract
    )<{ params: Promise<Params> }>(async (request, context) => {
      const lines = wantsLine(request)
      try {
        const params = await context.params
        const transfer = await findTransfer(params.ticket, 'upload')
        const principal =
          transfer && (await holder(transfer, 'create_upload_url'))
        if (!principal) {
          if (transfer) setAuditOutcome('denied')
          return gone(request)
        }
        const answer = await handle(
          request,
          { transfer, principal, fixed: uploadOf(transfer) },
          params
        )
        if (answer instanceof Response) return answer
        if (lines) return lineAnswer(stepLine(answer))
        return apiResponse(answer)
      } catch (error) {
        if (!lines) throw error
        const answer = errorResponse(
          error,
          contract,
          `${request.method} ${template}`
        )
        const { error: reason } = (await answer.json()) as { error: string }
        return lineAnswer(`failed (${reason})`, answer.status, answer.headers)
      }
    }),
    gone
  )
}
