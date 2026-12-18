import type { Prisma } from '@prisma/client'
import * as z from 'zod'

import type { ArchiveEntrySelector } from '@/lib/archives/index-cache'
import { ARCHIVE_BROWSE_LIMITS } from '@/lib/archives/shared'
import { lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { hashApiToken } from '@/lib/integrations/tokens'
import { SWEEP_BATCH, inBatches } from '@/lib/oauth/cleanup'
import { isLinkToken, newLinkToken } from '@/lib/security/link-token'
import type { UploadRequestOptions } from '@/lib/uploads/schema'

import type { AgentPrincipal } from './auth'
import { ToolError } from './tool'

/**
 * What a transfer URL is for. `download` sends one file and `archive-entry`
 * one file inside an archive; both can be used again until they expire.
 * `upload` takes one file and `export` sends the account's data export; each
 * is used once.
 */
export type TransferKind = 'download' | 'archive-entry' | 'upload' | 'export'

/**
 * How long a download URL works, for a file or for an entry of an archive.
 * It can be used again, so ranges and resumes work.
 */
export const DOWNLOAD_MINUTES = 10
/** How long an upload URL waits for its one upload to start. */
export const UPLOAD_MINUTES = 15
/**
 * How long an upload URL is kept for the upload that took it. Its minutes
 * are for starting, and a large file can take far longer to arrive.
 */
export const UPLOAD_HOLD_HOURS = 24
/** How long an export URL waits for its one download to start. */
export const EXPORT_MINUTES = 15
/**
 * How long an export URL is kept for the download that took it. Its minutes
 * are for starting, and a large account can take far longer to send.
 */
export const EXPORT_HOLD_HOURS = 24
/**
 * The transfer URLs of one kind a credential may have outstanding. Download
 * links, upload URLs and export URLs are counted apart, so reading many files
 * cannot block uploads. Links to files and to archive entries are the same
 * to whoever holds them, and share one count.
 */
export const MAX_OUTSTANDING_TRANSFERS = 20

/** The kinds `read_file` hands out as download links, counted together. */
const LINK_KINDS: readonly TransferKind[] = ['download', 'archive-entry']

/** A credential already has as many transfer URLs of one kind as it may. */
export class TransferLimitError extends ToolError {
  constructor(kind: string) {
    super(
      kind === 'upload'
        ? `This connection already has ${MAX_OUTSTANDING_TRANSFERS} upload URLs waiting. Use them, or wait: one that was never used expires ${UPLOAD_MINUTES} minutes after it was made, and one whose upload never finished after ${UPLOAD_HOLD_HOURS} hours.`
        : kind === 'export'
          ? `This connection already has ${MAX_OUTSTANDING_TRANSFERS} export URLs waiting. Use one, or wait: one that was never used expires ${EXPORT_MINUTES} minutes after it was made.`
          : // A download link can be used again and again, so using one frees nothing.
            `This connection already has ${MAX_OUTSTANDING_TRANSFERS} download links waiting. Wait a few minutes for them to expire.`
    )
    this.name = 'TransferLimitError'
  }
}

export const TRANSFER_PATH = '/api/mcp/transfer'

/** What an upload URL fixes when it is made; the upload request cannot change any of it. */
export type UploadTransfer = {
  /** Replaces the name the upload request gives the file. */
  filename?: string
  options: UploadRequestOptions
  /** The file password as the file will store it; the password itself is never kept. */
  passwordHash?: string | null
}

type TransferRow = Prisma.AgentTransferGetPayload<object>

// A digest for looking up a high-entropy secret, as named tokens use.
const secretHash = hashApiToken

async function createTransfer(
  principal: AgentPrincipal,
  origin: string,
  minutes: number,
  data: { kind: TransferKind } & Partial<
    Pick<Prisma.AgentTransferUncheckedCreateInput, 'fileId' | 'options'>
  >
) {
  const owner = {
    userId: principal.user.id,
    credential: principal.credentialKey,
  }
  const now = new Date()
  const secret = newLinkToken()
  const expiresAt = new Date(now.getTime() + minutes * 60_000)
  // The account's row lock makes the count and the new row one step, so
  // simultaneous calls cannot pass the limit together.
  await prisma.$transaction(async (tx) => {
    await lockUserRow(tx, owner.userId)
    // Expired URLs are cleared as new ones are made, on top of the periodic sweep.
    await tx.agentTransfer.deleteMany({
      where: { ...owner, expiresAt: { lte: now } },
    })
    const counted = LINK_KINDS.includes(data.kind)
      ? { in: [...LINK_KINDS] }
      : data.kind
    if (
      (await tx.agentTransfer.count({ where: { ...owner, kind: counted } })) >=
      MAX_OUTSTANDING_TRANSFERS
    )
      throw new TransferLimitError(data.kind)
    await tx.agentTransfer.create({
      data: { ...owner, ...data, secretHash: secretHash(secret), expiresAt },
    })
  })
  return {
    url: `${origin}${TRANSFER_PATH}/${secret}`,
    expires_at: expiresAt.toISOString(),
  }
}

/**
 * How a download link was made, so it is rechecked the same way at use:
 * `owner` for the account's own file, `moderator` for a file of `accountId`
 * that a moderator read. Neither ever satisfies the other's recheck.
 */
export type TransferMode =
  { as: 'owner' } | { as: 'moderator'; accountId: string }

/**
 * Where a row records the mode: the moderated account, in `options`, which
 * download links otherwise use only for an archive entry. A row without it
 * was made in owner mode.
 */
const MODERATED = 'moderating'

/** What a download link stores in `options` for its mode. */
const modeOptions = (account: string | undefined) =>
  account ? { [MODERATED]: account } : {}

/**
 * A URL that downloads one of the account's files for the next few minutes,
 * or, given `account`, one of that account's files for a moderator.
 */
export function createDownloadUrl(
  principal: AgentPrincipal,
  origin: string,
  fileId: string,
  account?: string
) {
  return createTransfer(principal, origin, DOWNLOAD_MINUTES, {
    kind: 'download',
    fileId,
    ...(account && { options: modeOptions(account) }),
  })
}

/**
 * The mode a download link was made in, read back from its row; null when
 * the row records one that cannot be read, which no link may be used with.
 */
export function modeOf(transfer: TransferRow): TransferMode | null {
  const options = transfer.options
  if (
    options === null ||
    typeof options !== 'object' ||
    Array.isArray(options) ||
    !Object.hasOwn(options, MODERATED)
  )
    return { as: 'owner' }
  const accountId = (options as Record<string, unknown>)[MODERATED]
  return typeof accountId === 'string' && accountId
    ? { as: 'moderator', accountId }
    : null
}

/**
 * An entry of an archive, by its path or by its position in the listing, as
 * `readArchiveEntry` takes it.
 */
const entrySelector = z.union([
  z.strictObject({
    path: z.string().min(1).max(ARCHIVE_BROWSE_LIMITS.pathLength),
  }),
  // As many digits as the entry route reads.
  z.strictObject({ position: z.number().int().min(0).max(999_999_999) }),
])

/**
 * A URL that downloads one entry of an archive among the account's files for
 * the next few minutes, or, given `account`, among that account's files for
 * a moderator.
 */
export async function createEntryUrl(
  principal: AgentPrincipal,
  origin: string,
  fileId: string,
  entry: ArchiveEntrySelector,
  account?: string
) {
  return createTransfer(principal, origin, DOWNLOAD_MINUTES, {
    kind: 'archive-entry',
    fileId,
    options: { entry: entrySelector.parse(entry), ...modeOptions(account) },
  })
}

/** The entry a URL was made for, read back from its row; null when the row names none. */
export function entryOf(transfer: TransferRow): ArchiveEntrySelector | null {
  const entry = entrySelector.safeParse(
    (transfer.options as { entry?: unknown } | null)?.entry
  )
  return entry.success ? entry.data : null
}

/**
 * A URL that downloads the account's data export, once. It fixes nothing but
 * whose export it is: the export is built when the download starts.
 */
export function createExportUrl(principal: AgentPrincipal, origin: string) {
  return createTransfer(principal, origin, EXPORT_MINUTES, { kind: 'export' })
}

/** A URL that takes one upload with the options fixed here. */
export function createUploadUrl(
  principal: AgentPrincipal,
  origin: string,
  upload: UploadTransfer
) {
  return createTransfer(principal, origin, UPLOAD_MINUTES, {
    kind: 'upload',
    options: upload as Prisma.InputJsonValue,
  })
}

/**
 * The unexpired transfer a URL's secret names, when it is of a kind the
 * request is for.
 */
export async function findTransfer(
  secret: string,
  kind: TransferKind | readonly TransferKind[]
): Promise<TransferRow | null> {
  if (!isLinkToken(secret)) return null
  const transfer = await prisma.agentTransfer.findUnique({
    where: { secretHash: secretHash(secret) },
  })
  const wanted: readonly string[] = typeof kind === 'string' ? [kind] : kind
  return transfer &&
    wanted.includes(transfer.kind) &&
    transfer.expiresAt > new Date()
    ? transfer
    : null
}

/**
 * Take a single-use URL for one request, and keep its row for `holdHours`.
 * One conditional write decides, so only one request gets the URL: a second
 * one, even a simultaneous one, is refused. When `claimedAt` is supplied it
 * is stored as the claim fence so `release`, `endExport` and `consumeUpload`
 * act only on the claim this request took.
 */
async function claim(
  id: string,
  holdHours: number,
  claimedAt = new Date()
): Promise<boolean> {
  const { count } = await prisma.agentTransfer.updateMany({
    where: { id, claimedAt: null, expiresAt: { gt: claimedAt } },
    data: {
      claimedAt,
      expiresAt: new Date(claimedAt.getTime() + holdHours * 3_600_000),
    },
  })
  return count === 1
}

/**
 * Give a single-use URL back, with the `minutes` it had from when it was
 * made: it can be used again until then. Fenced on `claimedAt` so a delayed
 * or duplicate release never clears a different request's active claim or
 * rewinds its expiry into the past.
 */
async function release(
  id: string,
  minutes: number,
  claimedAt?: Date
): Promise<void> {
  try {
    const held = await prisma.agentTransfer.findUnique({
      where: { id },
      select: { createdAt: true, claimedAt: true },
    })
    if (!held?.claimedAt) return
    const fence = claimedAt ?? held.claimedAt
    if (held.claimedAt.getTime() !== fence.getTime()) return
    await prisma.agentTransfer.updateMany({
      where: { id, claimedAt: fence },
      data: {
        claimedAt: null,
        expiresAt: new Date(held.createdAt.getTime() + minutes * 60_000),
      },
    })
  } catch {
    // A URL that cannot be given back stays taken until it is swept.
  }
}

/**
 * Take an upload URL for this request. Only one request gets it: a second
 * one, even a simultaneous one, is refused. From here the row is kept for the
 * upload using it: publication has to find it, so the sweep of expired URLs
 * must not take it from under a file that is still arriving.
 */
export function claimUpload(id: string, claimedAt?: Date): Promise<boolean> {
  return claim(id, UPLOAD_HOLD_HOURS, claimedAt)
}

/**
 * Give an upload URL back when its upload failed before a file was
 * published, with the time it had: it can be used again until then.
 */
export function releaseUpload(id: string, claimedAt?: Date): Promise<void> {
  return release(id, UPLOAD_MINUTES, claimedAt)
}

/**
 * Take an export URL for this request, as an upload URL is taken: only one
 * request gets it. The row is kept while the export is sent, so the URL
 * stays taken, and counted, for as long as its download runs.
 */
export function claimExport(id: string, claimedAt?: Date): Promise<boolean> {
  return claim(id, EXPORT_HOLD_HOURS, claimedAt)
}

/**
 * Give an export URL back when its export failed before a byte of it was
 * sent, with the time it had: it can be used again until then.
 */
export function releaseExport(id: string, claimedAt?: Date): Promise<void> {
  return release(id, EXPORT_MINUTES, claimedAt)
}

/**
 * Remove an export URL once its download has ended, whether it finished or
 * broke off part way: either way the URL is used up.
 */
export async function endExport(id: string, claimedAt?: Date): Promise<void> {
  try {
    await prisma.agentTransfer.deleteMany({
      where: claimedAt ? { id, claimedAt } : { id },
    })
  } catch {
    // A row that cannot be removed stays taken until it is swept.
  }
}

/** The upload a URL fixed, read back from its row. */
export function uploadOf(transfer: TransferRow): UploadTransfer {
  return (transfer.options ?? { options: {} }) as UploadTransfer
}

/**
 * Removes expired transfer URLs; the periodic maintenance runs it. Like
 * every sweep it takes only rows nobody else holds and leaves the rest to
 * its next run (see `inBatches`), and it compares times as UTC without a
 * zone, as Prisma keeps them.
 */
export async function deleteExpiredTransfers(now = new Date()) {
  return inBatches(
    () => prisma.$executeRaw`
      WITH gone AS MATERIALIZED (
        SELECT "id" FROM "AgentTransfer"
        WHERE "expiresAt" <= (${now}::timestamptz AT TIME ZONE 'UTC')
        ORDER BY "id" LIMIT ${SWEEP_BATCH} FOR UPDATE SKIP LOCKED
      )
      DELETE FROM "AgentTransfer" USING gone
      WHERE "AgentTransfer"."id" = gone."id"
    `
  )
}

/**
 * Remove an upload URL in the transaction that publishes its file, and say
 * whether it was there to remove. The URL is then gone exactly when the file
 * exists, so it can never publish a second one, and a publication that rolls
 * back leaves it to be released. False means the URL was already gone, taken
 * with the connection it was made for or used by another publication, and
 * the caller must publish nothing.
 */
export async function consumeUpload(
  tx: Prisma.TransactionClient,
  id: string,
  claimedAt?: Date
): Promise<boolean> {
  const { count } = await tx.agentTransfer.deleteMany({
    where: claimedAt ? { id, claimedAt } : { id },
  })
  return count === 1
}
