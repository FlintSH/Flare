import type { File, Prisma } from '@prisma/client'
import * as z from 'zod'

import type { ArchiveEntrySelector } from '@/lib/archives/index-cache'
import { ARCHIVE_BROWSE_LIMITS } from '@/lib/archives/shared'
import { lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import type { AccountFileFilters } from '@/lib/files/manage'
import { hashApiToken } from '@/lib/integrations/tokens'
import { SWEEP_BATCH, inBatches } from '@/lib/oauth/cleanup'
import { isLinkToken, newLinkToken } from '@/lib/security/link-token'
import { decryptSecret, encryptSecret } from '@/lib/security/secret-box'
import type { UploadRequestOptions } from '@/lib/uploads/schema'

import type { AgentPrincipal } from './auth'
import { stillSignedIn } from './publish-check'
import { ToolError } from './tool'
import type { ListRequest } from './tools/selection'

/**
 * What a transfer URL is for. `download` sends one file and `archive-entry`
 * one file inside an archive; both can be used again until they expire.
 * `download-set` lists several files and sends each, `upload` takes as many
 * files as it was made for, and `export` sends the account's data export,
 * once. `secret` shows a new token or signing secret, once.
 */
export type TransferKind =
  'download' | 'archive-entry' | 'download-set' | 'upload' | 'export' | 'secret'

/**
 * How long a download URL works, for a file or for an entry of an archive.
 * It can be used again, so ranges and resumes work.
 */
export const DOWNLOAD_MINUTES = 10
/** How long a URL that takes or sends several files waits for its first use. */
export const START_MINUTES = 15
/**
 * How long such a URL works after it was last used. Its minutes are for
 * starting: a large file or a folder can take far longer to arrive, and one
 * that was interrupted is continued through the same URL.
 */
export const HOLD_HOURS = 24
/** The most files one upload URL takes. */
export const MAX_UPLOAD_FILES = 10_000
/**
 * Uploads an upload URL may leave unfinished on top of the files it still
 * takes: room to start again with a file that changed, and a bound on what
 * someone who came by the URL can leave behind.
 */
const SPARE_UPLOADS = 20
/** How long an export URL waits for its one download to start. */
export const EXPORT_MINUTES = 15
/**
 * How long an export URL is kept for the download that took it. Its minutes
 * are for starting, and a large account can take far longer to send.
 */
export const EXPORT_HOLD_HOURS = 24
/**
 * The transfer URLs of each kind a credential may have outstanding. They are
 * counted apart, so reading many files cannot block uploads. Links to files
 * and to archive entries are the same to whoever holds them, and share one
 * count. An upload URL counts until it has taken all its files.
 */
export const MAX_DOWNLOAD_LINKS = 200
export const MAX_DOWNLOAD_SETS = 50
export const MAX_UPLOAD_URLS = 50
export const MAX_EXPORT_URLS = 20
export const MAX_SECRET_URLS = 20

/** The kinds `read_file` hands out as download links, counted together. */
const LINK_KINDS: readonly TransferKind[] = ['download', 'archive-entry']

const OUTSTANDING_LIMITS: Record<TransferKind, number> = {
  download: MAX_DOWNLOAD_LINKS,
  'archive-entry': MAX_DOWNLOAD_LINKS,
  'download-set': MAX_DOWNLOAD_SETS,
  upload: MAX_UPLOAD_URLS,
  export: MAX_EXPORT_URLS,
  secret: MAX_SECRET_URLS,
}

const HELD = `one that was never used expires ${START_MINUTES} minutes after it was made, and one that was ${HOLD_HOURS} hours after its last use`

/** What a refusal says of a kind: what there are too many of, and what helps. */
const LIMIT_ADVICE: Record<TransferKind, string> = {
  // A download link can be used again and again, so using one frees nothing.
  download: `download links waiting. Wait up to ${DOWNLOAD_MINUTES} minutes for them to expire, or get many files through one URL with create_download_url.`,
  'archive-entry': `download links waiting. Wait up to ${DOWNLOAD_MINUTES} minutes for them to expire.`,
  'download-set': `URLs for several files waiting. Use one of them again, or wait: ${HELD}.`,
  upload: `upload URLs waiting. Use them, or wait: ${HELD}. One URL can take up to ${MAX_UPLOAD_FILES} files: set \`files\`.`,
  export: `export URLs waiting. Use one, or wait: one that was never used expires ${EXPORT_MINUTES} minutes after it was made.`,
  secret: `secrets waiting to be fetched. Fetch them, or wait up to ${START_MINUTES} minutes for them to expire.`,
}

/** A credential already has as many transfer URLs of one kind as it may. */
export class TransferLimitError extends ToolError {
  constructor(kind: TransferKind) {
    super(
      `This connection already has ${OUTSTANDING_LIMITS[kind]} ${LIMIT_ADVICE[kind]}`
    )
    this.name = 'TransferLimitError'
  }
}

export const TRANSFER_PATH = '/api/mcp/transfer'

/** What an upload URL fixes when it is made; an upload request cannot change any of it. */
export type UploadTransfer = {
  /** Replaces the name the upload request gives the file. */
  filename?: string
  /** Replaces the type the upload request claims. */
  mimeType?: string
  /** How many files it was made for. */
  files?: number
  /** Creates the folders above each file, under the chosen one. */
  keepFolders?: boolean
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
    Pick<
      Prisma.AgentTransferUncheckedCreateInput,
      'fileId' | 'options' | 'filesLeft'
    >
  >,
  within?: Prisma.TransactionClient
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
  const insert = async (tx: Prisma.TransactionClient) => {
    await lockUserRow(tx, owner.userId)
    // A token's new secret takes the URLs made with the old one along. One
    // made meanwhile is seen there, or refused here.
    await stillSignedIn(tx, principal)
    // Expired URLs are cleared as new ones are made, on top of the periodic sweep.
    await tx.agentTransfer.deleteMany({
      where: { ...owner, expiresAt: { lte: now } },
    })
    const counted = LINK_KINDS.includes(data.kind)
      ? { in: [...LINK_KINDS] }
      : data.kind
    if (
      (await tx.agentTransfer.count({
        where: { ...owner, kind: counted, filesLeft: { gt: 0 } },
      })) >= OUTSTANDING_LIMITS[data.kind]
    )
      throw new TransferLimitError(data.kind)
    await tx.agentTransfer.create({
      data: { ...owner, ...data, secretHash: secretHash(secret), expiresAt },
    })
  }
  await (within ? insert(within) : prisma.$transaction(insert))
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
 * Where a row records the mode: the moderated account, in `options`, beside
 * the entry or the files the URL is for. A row without it was made in owner
 * mode.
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

/** The files a `download-set` URL was made for, as its row keeps them. */
export type FileSet =
  /** These files, by ID. */
  | { ids: string[] }
  /**
   * Whatever a list request finds when the URL is used. `seen` is what visual
   * search found for its words when the URL was made.
   */
  | { list: ListRequest; seen: string[] }
  /** Whatever a moderator's listing of the account finds. */
  | { listing: AccountFileFilters }

/**
 * A URL that lists several of the account's files and sends each, or, given
 * `account`, that account's for a moderator.
 */
export function createDownloadSetUrl(
  principal: AgentPrincipal,
  origin: string,
  set: FileSet,
  account?: string
) {
  return createTransfer(principal, origin, START_MINUTES, {
    kind: 'download-set',
    options: { set, ...modeOptions(account) } as Prisma.InputJsonObject,
  })
}

/** The files a URL was made for, read back from its row; null when it names none. */
export function setOf(transfer: TransferRow): FileSet | null {
  const { set } = (transfer.options ?? {}) as { set?: FileSet }
  return set && ('ids' in set || 'list' in set || 'listing' in set) ? set : null
}

/**
 * A URL that downloads the account's data export, once. It fixes nothing but
 * whose export it is: the export is built when the download starts.
 */
export function createExportUrl(principal: AgentPrincipal, origin: string) {
  return createTransfer(principal, origin, EXPORT_MINUTES, { kind: 'export' })
}

/** Something shown once: a token, a signing secret, or a tool's file that holds one. */
export type OneTimeSecret = {
  content: string
  contentType: string
  filename: string
}

/** The tools that hand a secret out, each its own permission to do so. */
export type SecretTool = 'save_api_token' | 'save_webhook'

const SECRET_PURPOSE = 'agent-transfer'

/**
 * A URL that shows a new secret once, made in the transaction that creates
 * it, so the secret never passes through the agent's conversation. Until it
 * is fetched the row holds it encrypted, as webhook secrets are kept. `of` is
 * the ID of the token or webhook it belongs to, so the URL goes when that is
 * given another secret or ends (`forgetSecrets` in the integrations service).
 */
export function createSecretUrl(
  tx: Prisma.TransactionClient,
  principal: AgentPrincipal,
  origin: string,
  tool: SecretTool,
  secret: OneTimeSecret,
  of: string
) {
  return createTransfer(
    principal,
    origin,
    START_MINUTES,
    {
      kind: 'secret',
      options: {
        tool,
        of,
        sealed: encryptSecret(JSON.stringify(secret), SECRET_PURPOSE),
      },
    },
    tx
  )
}

/** The tool a secret's URL came from, read back from its row. */
export const secretTool = (transfer: TransferRow) =>
  (transfer.options as { tool: SecretTool }).tool

/**
 * Take the secret a URL shows. Deleting its row decides, so of two requests
 * that arrive together one gets it; the other gets null, like any later one.
 */
export async function takeSecret(
  transfer: TransferRow
): Promise<OneTimeSecret | null> {
  const { count } = await prisma.agentTransfer.deleteMany({
    where: { id: transfer.id },
  })
  const { sealed } = (transfer.options ?? {}) as { sealed?: string }
  return count && sealed
    ? (JSON.parse(decryptSecret(sealed, SECRET_PURPOSE)) as OneTimeSecret)
    : null
}

/** A URL that takes uploads with the options fixed here. */
export function createUploadUrl(
  principal: AgentPrincipal,
  origin: string,
  upload: UploadTransfer
) {
  return createTransfer(principal, origin, START_MINUTES, {
    kind: 'upload',
    filesLeft: upload.files ?? 1,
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
 * Take an export URL for this request, and keep its row while the export is
 * sent. One conditional write decides, so only one request gets the URL: a
 * second one, even a simultaneous one, is refused. `claimedAt` is stored as
 * the fence `releaseExport` and `endExport` act on: only the claim this
 * request took.
 */
export async function claimExport(
  id: string,
  claimedAt = new Date()
): Promise<boolean> {
  const { count } = await prisma.agentTransfer.updateMany({
    where: { id, claimedAt: null, expiresAt: { gt: claimedAt } },
    data: {
      claimedAt,
      expiresAt: new Date(claimedAt.getTime() + EXPORT_HOLD_HOURS * 3_600_000),
    },
  })
  return count === 1
}

/**
 * Give an export URL back when its export failed before a byte of it was
 * sent, with the time it had from when it was made: it can be used again
 * until then. Fenced on `claimedAt`, so a delayed or duplicate release never
 * clears a different request's active claim or rewinds its expiry into the
 * past.
 */
export async function releaseExport(
  id: string,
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
        expiresAt: new Date(held.createdAt.getTime() + EXPORT_MINUTES * 60_000),
      },
    })
  } catch {
    // A URL that cannot be given back stays taken until it is swept.
  }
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
 * Keep a URL that takes or sends several files for another `HOLD_HOURS`, as
 * every use of it does. Written at most once an hour, so a file arriving in
 * thousands of parts doesn't write the row for each.
 */
export async function keepTransfer(transfer: TransferRow): Promise<void> {
  const now = Date.now()
  const until = now + HOLD_HOURS * 3_600_000
  if (transfer.expiresAt.getTime() > until - 3_600_000) return
  await prisma.agentTransfer.updateMany({
    where: {
      id: transfer.id,
      expiresAt: { gt: new Date(now), lt: new Date(until) },
    },
    data: { expiresAt: new Date(until) },
  })
}

/**
 * The file an upload URL already stored under this key, unless it was
 * deleted since. Sending the same file again is answered with it.
 */
export async function storedUpload(
  transfer: Pick<TransferRow, 'id' | 'userId'>,
  key: string | undefined,
  tx: Prisma.TransactionClient = prisma
): Promise<File | null> {
  if (!key) return null
  const upload = await tx.agentUpload.findUnique({
    where: { transferId_key: { transferId: transfer.id, key } },
  })
  return upload?.fileId
    ? tx.file.findFirst({
        where: { id: upload.fileId, userId: transfer.userId },
      })
    : null
}

/**
 * Hold an upload URL's row to the end of the transaction, and read how many
 * files it still takes. Whatever counts against the URL does so one after the
 * other. Nothing when the row is gone.
 */
async function holdUploadUrl(tx: Prisma.TransactionClient, id: string) {
  const [row] = await tx.$queryRaw<{ filesLeft: number }[]>`
    SELECT "filesLeft" FROM "AgentTransfer"
    WHERE "id" = ${id} FOR UPDATE
  `
  return row
}

/** Unfinished uploads looked at together when a URL has too many of them. */
const ENDED_BATCH = 100

/**
 * Note that a file is starting to arrive in parts under this key. False when
 * the URL may not leave one more unfinished, or is gone; the file itself when
 * another request has stored it since, for a stored key never starts over.
 * `ended` says whether an upload was refused or given up, and so holds no
 * place any more. It is asked only when the places are used up.
 */
export async function startUpload(
  tx: Prisma.TransactionClient,
  transfer: Pick<TransferRow, 'id' | 'userId'>,
  key: string,
  ended: (key: string) => Promise<boolean>
): Promise<boolean | File> {
  const row = await holdUploadUrl(tx, transfer.id)
  if (!row) return false
  const stored = await storedUpload(transfer, key, tx)
  if (stored) return stored
  const others = { transferId: transfer.id, fileId: null, key: { not: key } }
  const places = row.filesLeft + SPARE_UPLOADS
  if ((await tx.agentUpload.count({ where: others })) >= places) {
    const unfinished = await tx.agentUpload.findMany({
      where: others,
      select: { key: true },
    })
    const over: string[] = []
    for (let from = 0; from < unfinished.length; from += ENDED_BATCH) {
      const batch = unfinished.slice(from, from + ENDED_BATCH)
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- in batches, so no more than these files are open at once
      const states = await Promise.all(batch.map((upload) => ended(upload.key)))
      over.push(...batch.flatMap((upload, i) => (states[i] ? upload.key : [])))
    }
    if (unfinished.length - over.length >= places) return false
    await tx.agentUpload.deleteMany({
      where: { ...others, key: { in: over } },
    })
  }
  await tx.agentUpload.upsert({
    where: { transferId_key: { transferId: transfer.id, key } },
    create: { transferId: transfer.id, key },
    // The file it stored before was deleted.
    update: { fileId: null },
  })
  return true
}

/** What came of counting a file against an upload URL. */
export type UploadTaken =
  /** Counted: this file may be published. */
  | { taken: true }
  /** The URL is gone, or has taken all its files. */
  | { taken: false; reason: 'gone' | 'full' }
  /** An earlier request stored this file already. */
  | { taken: false; stored: File }

/**
 * Count one file against an upload URL in the transaction that publishes it.
 * The URL's row is held from here to the commit, so uploads through it are
 * counted one after the other: it never publishes more files than it was made
 * for, nor the same key twice, and a publication that rolls back takes
 * nothing. `gone` means the row went with the connection it was made for.
 */
export async function takeUpload(
  tx: Prisma.TransactionClient,
  transfer: Pick<TransferRow, 'id' | 'userId'>,
  key?: string
): Promise<UploadTaken> {
  const row = await holdUploadUrl(tx, transfer.id)
  if (!row) return { taken: false, reason: 'gone' }
  const stored = await storedUpload(transfer, key, tx)
  if (stored) return { taken: false, stored }
  if (row.filesLeft < 1) return { taken: false, reason: 'full' }
  await tx.agentTransfer.update({
    where: { id: transfer.id },
    data: { filesLeft: { decrement: 1 } },
  })
  return { taken: true }
}

/** Record which file a key became, in the transaction that publishes it. */
export async function recordUpload(
  tx: Prisma.TransactionClient,
  transferId: string,
  key: string | undefined,
  fileId: string
): Promise<void> {
  if (!key) return
  await tx.agentUpload.upsert({
    where: { transferId_key: { transferId, key } },
    create: { transferId, key, fileId },
    update: { fileId },
  })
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
