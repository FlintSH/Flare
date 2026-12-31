import type { Prisma } from '@prisma/client'
import { z } from 'zod'

import { HttpError } from '@/lib/http/errors'
import { parseInput } from '@/lib/http/request'
import { spendLimit, uploadLimiter } from '@/lib/security/rate-limit'
import {
  type UploadMetadata,
  abandonChunkUpload,
  completeChunkUpload,
  getUploadMetadata,
  requireUploadMetadata,
  startChunkUpload,
} from '@/lib/uploads/chunks'
import { MAX_UPLOAD_PARTS, PROXY_MAX_PART_BYTES } from '@/lib/uploads/defaults'
import { UploadError } from '@/lib/uploads/options'
import { receiveUploadPart } from '@/lib/uploads/receive-part'

import type { AgentPrincipal } from './auth'
import {
  claimUpload,
  type findTransfer,
  holdUpload,
  releaseUpload,
  uploadOf,
} from './transfer'

type Transfer = NonNullable<Awaited<ReturnType<typeof findTransfer>>>

/**
 * Every part but the last has this size. It is the most S3 storage takes
 * through Flare, and fits the 100 MB Cloudflare allows one request.
 */
export const PART_BYTES = PROXY_MAX_PART_BYTES

/**
 * Sends a file in parts with what any POSIX system has. It asks again where a
 * request fails in passing, and run a second time it goes on with the part
 * Flare names. Only `url` is filled in, which holds nothing a shell reads.
 */
export const partsCommand = (url: string) => `(
f="/path/to/file"
u="${url}"
t=$(mktemp -d) || exit 1
trap 'rm -rf "$t"' EXIT
send() {
  i=0
  while :; do
    s=$(curl -sS -o "$t/answer" -w '%{http_code}' "$@")
    case $s in
      2??) return ;;
      000|408|429|5??) i=$((i+1)); [ $i -lt 20 ] && sleep 5 && continue ;;
    esac
    echo "Upload stopped with status $s" >&2; cat "$t/answer" >&2; exit 1
  done
}
size=$(wc -c < "$f") || exit 1
send --data-urlencode "filename=\${f##*/}" -d "size=$((size))" "$u"
n=$(sed 's/.*"next_part":\\([0-9]*\\).*/\\1/' "$t/answer")
while [ $(((n-1)*${PART_BYTES})) -lt $((size)) ]; do
  dd if="$f" of="$t/part" bs=${PART_BYTES} skip=$((n-1)) count=1 2>"$t/error" || { cat "$t/error" >&2; exit 1; }
  send -T "$t/part" "$u?part=$n"
  n=$((n+1))
done
send -d finish=1 "$u"
cat "$t/answer"
)`

const startSchema = z.object({
  filename: z.string().min(1).max(255),
  size: z.coerce.number().int().positive(),
})

const partCount = ({ totalSize }: UploadMetadata) =>
  Math.ceil(totalSize / PART_BYTES)

const partLength = ({ totalSize }: UploadMetadata, part: number) =>
  Math.min(PART_BYTES, totalSize - (part - 1) * PART_BYTES)

/** The first part that has not arrived whole, or one past the last. */
function nextPart(metadata: UploadMetadata) {
  const count = partCount(metadata)
  // Joining used the parts up, so none can be missing.
  if (metadata.assembly === 'joined') return count + 1
  let part = 1
  while (
    part <= count &&
    metadata.parts?.[part]?.size === partLength(metadata, part)
  )
    part++
  return part
}

/** The session of an upload that has started, and the claim that holds its URL. */
function startedUpload(transfer: Transfer) {
  const { session } = uploadOf(transfer)
  if (!session || !transfer.claimedAt)
    throw new HttpError(
      409,
      'No upload in parts has started with this URL. Send a form with `filename` and `size` first.'
    )
  return { session, claimedAt: transfer.claimedAt }
}

/** Gives the URL back when its session is over, so the upload can start again. */
async function releaseIfOver(
  transfer: Transfer,
  session: string,
  claimedAt: Date
) {
  if (!(await getUploadMetadata(session)))
    await releaseUpload(transfer, claimedAt)
}

/** Starts the upload, or says how far the one this URL started has come. */
export async function startParts(
  transfer: Transfer,
  principal: AgentPrincipal,
  form: FormData
) {
  const { filename, size } = parseInput(startSchema, Object.fromEntries(form))
  if (size > PART_BYTES * MAX_UPLOAD_PARTS)
    throw new UploadError(
      `A file sent in parts can have up to ${PART_BYTES * MAX_UPLOAD_PARTS} bytes.`,
      413
    )
  const upload = uploadOf(transfer)
  if (transfer.claimedAt && upload.session) {
    const { session, claimedAt } = startedUpload(transfer)
    try {
      const metadata = await requireUploadMetadata(principal.user, session)
      if (metadata.totalSize !== size)
        throw new HttpError(
          409,
          `This upload URL is taking a file of ${metadata.totalSize} bytes. Call create_upload_url for another file.`
        )
      return { part_bytes: PART_BYTES, next_part: nextPart(metadata) }
    } catch (error) {
      await releaseIfOver(transfer, session, claimedAt)
      throw error
    }
  }
  const claimedAt = new Date()
  if (!(await claimUpload(transfer.id, claimedAt)))
    throw new HttpError(
      409,
      'This upload URL is in use by another upload. Call create_upload_url for a new one.'
    )
  try {
    await spendLimit(uploadLimiter, transfer.credential)
    const { uploadId } = await startChunkUpload(
      principal.user,
      {
        filename: upload.filename ?? filename,
        mimeType: upload.mimeType ?? 'application/octet-stream',
        size,
        partSize: PART_BYTES,
      },
      upload.options,
      upload.passwordHash
    )
    if (
      !(await holdUpload(transfer.id, claimedAt, {
        ...upload,
        session: uploadId,
      }))
    ) {
      await abandonChunkUpload(principal.user, uploadId)
      throw new HttpError(403, 'This upload URL may no longer be used.')
    }
    return { part_bytes: PART_BYTES, next_part: 1 }
  } catch (error) {
    await releaseUpload(transfer, claimedAt)
    throw error
  }
}

/** Takes the part `?part=` numbers. A part can be sent again. */
export async function receivePart(
  request: Request,
  transfer: Transfer,
  principal: AgentPrincipal
) {
  const { session, claimedAt } = startedUpload(transfer)
  try {
    const metadata = await requireUploadMetadata(principal.user, session)
    const part = Number(new URL(request.url).searchParams.get('part'))
    if (!Number.isInteger(part) || part < 1 || part > partCount(metadata))
      throw new UploadError(
        `\`part\` must be a number from 1 to ${partCount(metadata)}.`
      )
    const { size } = await receiveUploadPart(
      request,
      principal.user,
      session,
      part
    )
    const expected = partLength(metadata, part)
    if (size !== expected)
      throw new UploadError(
        `Part ${part} must have ${expected} bytes, but ${size} arrived. Send it again.`
      )
    await holdUpload(transfer.id, claimedAt)
    return { part }
  } catch (error) {
    await releaseIfOver(transfer, session, claimedAt)
    throw error
  }
}

/**
 * Joins the parts and publishes the file. Asked again, it answers with the
 * same file. `authorize` makes the last check in the publishing transaction.
 */
export async function finishParts(
  transfer: Transfer,
  principal: AgentPrincipal,
  authorize: (
    claimedAt: Date
  ) => (tx: Prisma.TransactionClient) => Promise<void>
) {
  const { session, claimedAt } = startedUpload(transfer)
  const { options } = uploadOf(transfer)
  try {
    const metadata = await requireUploadMetadata(principal.user, session)
    const next = nextPart(metadata)
    if (next <= partCount(metadata))
      throw new UploadError(
        `Part ${next} has not arrived. Send it, then finish again.`
      )
    return await completeChunkUpload(
      principal.user,
      session,
      {
        parts: Object.entries(metadata.parts ?? {}).map(([part, { etag }]) => ({
          PartNumber: Number(part),
          ETag: etag,
        })),
        // A length of time counts from the end of the upload, as it does for a
        // file sent whole.
        ...(options.expiresAt === undefined && {
          expiration: metadata.options?.expiration,
        }),
      },
      authorize(claimedAt)
    )
  } catch (error) {
    await releaseIfOver(transfer, session, claimedAt)
    throw error
  }
}
