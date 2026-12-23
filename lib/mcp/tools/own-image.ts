import type { Prisma } from '@prisma/client'

import {
  IMAGE_NAMES,
  type ImagePolicy,
  imageType,
} from '@/lib/customization/image'
import { readBoundedStream } from '@/lib/files/stream-guard'
import { getStorageProvider } from '@/lib/storage'
import { formatBytes } from '@/lib/utils/size'

import { type ToolContext, ToolError } from '../tool'
import { ownFile, sizeBytes } from './shared'

/**
 * One of the account's own images, read to become something anyone can see:
 * an avatar, the instance's logo, its favicon.
 */
export type ImageUse = {
  /** The kind of thing it becomes: `an avatar`. */
  a: string
  /** The one it becomes: `the avatar`. */
  the: string
  policy: ImagePolicy
  /** The effect a file that is not public needs on top. */
  hiddenEffect: string
}

/** What a chosen file must be, for a tool's argument and its refusals. */
export function imageRule({ a, policy }: Pick<ImageUse, 'a' | 'policy'>) {
  const names = policy.types.map((type) => IMAGE_NAMES[type])
  const types =
    names.length > 1
      ? `${names.slice(0, -1).join(', ')} or ${names.at(-1)}`
      : names[0]
  return `${a[0].toUpperCase()}${a.slice(1)} is a ${types} image of at most ${formatBytes(policy.maxBytes)}.`
}

export type OwnImage = {
  bytes: Buffer
  /** The type its bytes show. */
  type: ImagePolicy['types'][number]
  /**
   * Run in the transaction that publishes the image, before the call's own
   * `recheck`: the file as it is now. Its row is held to the commit, so the
   * owner hiding it either committed before this read or waits for it.
   */
  stillShareable(tx: Prisma.TransactionClient): Promise<void>
}

/**
 * The bytes of the account's own image. The recorded type and size are
 * checked before anything is read, and no more is read than the policy
 * allows. What it becomes is served to everyone, so a file that is not public
 * is only copied for a connection that may change sharing. That is asked as
 * the call starts and again when the image is published, because reading the
 * file takes time in which its owner can hide it.
 */
export async function ownImage(
  { principal, request, requireEffect }: ToolContext,
  reference: string,
  use: ImageUse
): Promise<OwnImage> {
  const file = await ownFile(principal, reference, {
    id: true,
    userId: true,
    name: true,
    mimeType: true,
    size: true,
    path: true,
    visibility: true,
    password: true,
  })
  const { types, maxBytes } = use.policy
  const rule = imageRule(use)
  if (!(types as readonly string[]).includes(file.mimeType))
    throw new ToolError(
      `"${file.name}" is ${file.mimeType}, which cannot be ${use.a}. ${rule}`
    )
  const tooLarge = (size: string) =>
    new ToolError(
      `"${file.name}" is ${size}, which is too large for ${use.a}. ${rule}`
    )
  const recorded = sizeBytes(file.size)
  if (recorded > maxBytes) throw tooLarge(`${recorded} bytes`)
  const notAnImage = new ToolError(
    `"${file.name}" is stored as ${file.mimeType}, but its contents are not such an image. ${rule}`
  )
  if (!recorded) throw notAnImage
  /** Requires what copying a hidden file needs; a file anyone can open needs nothing. */
  const requireShareable = (
    now: { visibility: string; password: string | null },
    suffix = ''
  ) => {
    const hidden =
      now.visibility !== 'PUBLIC'
        ? 'private'
        : now.password
          ? 'protected by a password'
          : null
    if (!hidden) return
    try {
      requireEffect(use.hiddenEffect)
    } catch (error) {
      if (!(error instanceof ToolError)) throw error
      throw new ToolError(
        `"${file.name}" is ${hidden}, and ${use.a} is visible to anyone, so making it ${use.the} needs Change sharing. An image that is public and has no password does not. ${error.message}${suffix}`,
        'denied'
      )
    }
  }
  requireShareable(file)
  const stillShareable = async (tx: Prisma.TransactionClient) => {
    // A row somebody is changing or deleting is passed over, never waited
    // for: this transaction can hold the account's row, which a deletion
    // asks for after the file's.
    const [now] = await tx.$queryRaw<
      { visibility: string; password: string | null }[]
    >`
      SELECT "visibility"::text AS "visibility", "password" FROM "File"
      WHERE "id" = ${file.id} AND "userId" = ${file.userId}
      FOR SHARE SKIP LOCKED
    `
    if (!now)
      throw new ToolError(
        `"${file.name}" was deleted or is being changed right now, so it was not made ${use.the}. Call again if it should still be.`
      )
    requireShareable(now, ' It was hidden while the call was running.')
  }
  const storage = await getStorageProvider()
  // One byte past the limit shows a file larger than its recorded size.
  const stream = await storage.getFileStream(
    file.path,
    { start: 0, end: maxBytes },
    request.signal
  )
  const bytes = await readBoundedStream(stream, {
    idleMs: 30_000,
    maxBytes,
    signal: request.signal,
  })
  if (!bytes) throw tooLarge(`over ${maxBytes} bytes in storage`)
  // The recorded type is what the uploader said; the bytes decide.
  const type = imageType(bytes)
  if (!type || !types.includes(type)) throw notAnImage
  return { bytes, type, stillShareable }
}
