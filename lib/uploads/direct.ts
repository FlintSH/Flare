import type { File, Prisma } from '@prisma/client'

import { setAuditTarget } from '@/lib/audit'
import type { AuthenticatedUser } from '@/lib/auth/api-auth'
import { getConfig } from '@/lib/config'
import { parseSingleFileUpload } from '@/lib/files/streaming-upload'
import { hasPermission } from '@/lib/permissions/catalog'
import { getStorageProvider } from '@/lib/storage'

import { overCapacity, uploadCapacity } from './capacity'
import { uploadDisplayName } from './display-name'
import {
  cleanupUncommittedUpload,
  finalizeUpload,
  prepareUploadDestination,
} from './finalize'
import { uploadLinks } from './links'
import {
  UploadError,
  applyUploadOverrides,
  parseUploadFields,
  requestUploadOptions,
  resolveUploadOptions,
} from './options'
import type { UploadRequestOptions } from './schema'

/**
 * An upload an agent makes through the MCP server, where a tool or an upload
 * URL decided everything before the bytes arrive. Nothing in the request can
 * change it, and the file is marked as an agent's.
 */
export type FixedUpload = {
  /** Every option, decided by the caller; the request's headers, query and form fields are ignored. */
  options: UploadRequestOptions
  /** Replaces the multipart part's filename. */
  filename?: string
  /** Replaces the type the multipart part claims. */
  mimeType?: string
  isPaste?: boolean
  /** A password hash prepared earlier, in place of `options.password`. */
  passwordHash?: string | null
  /** Runs inside the publishing transaction after the existing rechecks; throw to refuse. */
  authorize?: (tx: Prisma.TransactionClient) => Promise<void>
  /** Chooses the folder there, given the one in `options`; it may create it. */
  fileInto?: (
    tx: Prisma.TransactionClient,
    chosen: string | null
  ) => Promise<string | null>
  /** Runs in that transaction once the file's row is there; throw to publish nothing. */
  published?: (tx: Prisma.TransactionClient, file: File) => Promise<void>
  /**
   * Runs as the file starts to arrive, with the fields the form sent before
   * it, and may name it. Without a name the one fixed above stands.
   */
  place?: (fields: Record<string, string>) => Promise<{ filename?: string }>
}

/**
 * Thrown by `place` or `authorize` when an earlier request already stored
 * this file: nothing is stored again, and that file is the answer.
 */
export class AlreadyStored extends Error {
  constructor(readonly file: File) {
    super('This file is already stored.')
    this.name = 'AlreadyStored'
  }
}

type UploadLinks = ReturnType<typeof uploadLinks>

/**
 * Store the one file a multipart form sends and publish it. The file is
 * stored as it streams in, before Flare has read the fields after it, so its
 * profile, folder and naming come from the request's headers or query, and
 * the form's fields may only repeat them. A caller that passes `fixed` has
 * chosen all of that itself: the request then supplies only the file, and the
 * answer also names the new file's ID.
 */
export function directUpload(
  request: Request,
  user: AuthenticatedUser
): Promise<UploadLinks>
export function directUpload(
  request: Request,
  user: AuthenticatedUser,
  fixed: FixedUpload
): Promise<UploadLinks & { id: string }>
export async function directUpload(
  request: Request,
  user: AuthenticatedUser,
  fixed?: FixedUpload
): Promise<UploadLinks | (UploadLinks & { id: string })> {
  const isPaste = fixed
    ? fixed.isPaste === true
    : request.headers.get('X-Flare-Paste') === 'true'
  if (isPaste && !hasPermission(user, 'pastes.create'))
    throw new UploadError('You do not have permission to create pastes.', 403)
  if (!request.headers.get('content-type')?.includes('multipart/form-data'))
    throw new UploadError('Content-Type must be multipart/form-data.')
  const fixedName =
    fixed?.filename === undefined
      ? undefined
      : uploadDisplayName(fixed.filename)
  if (fixedName === null) throw new UploadError('Invalid filename.')
  const selected = await resolveUploadOptions(
    user,
    fixed ? fixed.options : requestUploadOptions(request)
  )
  const capacity = uploadCapacity(await getConfig(), user, user.storageUsed)
  const assertRoom = () => {
    if (!(capacity.quotaBytes > 0)) throw overCapacity('quota')
  }
  // A file that is stored already needs no room, which only `place` can tell.
  if (!fixed?.place) assertRoom()
  const storage = await getStorageProvider()
  let filePath = ''
  const earlier: { error?: AlreadyStored } = {}
  try {
    // react-doctor-disable-next-line react-doctor/async-defer-await -- `earlier` is set while the form is read
    const { upload, fields, limitHit } = await parseSingleFileUpload({
      req: request,
      storageProvider: storage,
      maxBytes: capacity.fileBytes,
      quotaLimitBytes: Math.max(0, capacity.quotaBytes),
      onLateCleanup: (latePath) => {
        void cleanupUncommittedUpload(storage, latePath)
      },
      resolveDestination: async ({ filename, fields }) => {
        let named: string | undefined
        try {
          named = (await fixed?.place?.(fields))?.filename
        } catch (error) {
          if (!(error instanceof AlreadyStored)) throw error
          // Its sender is still sending it: read it all, so the answer
          // arrives instead of a broken connection.
          earlier.error = error
          return null
        }
        assertRoom()
        const destination = await prepareUploadDestination(
          user,
          named ?? fixedName ?? filename,
          selected
        )
        filePath = destination.filePath
        return destination
      },
    })
    if (earlier.error) throw earlier.error
    if (limitHit) throw overCapacity(limitHit)
    if (!upload) throw new UploadError('No file provided.')
    const file = await finalizeUpload({
      user,
      storage,
      ...upload,
      signal: AbortSignal.timeout(60_000),
      // Fixed options stand as resolved: no field of the form changes them.
      options: fixed
        ? selected
        : applyUploadOverrides(user, selected, parseUploadFields(fields)),
      isPaste,
      ...(fixed && {
        ...(fixed.mimeType && { mimeType: fixed.mimeType }),
        passwordHash: fixed.passwordHash,
        authorize: fixed.authorize,
        fileInto: fixed.fileInto,
        published: fixed.published,
        byAgent: true,
        // These callers hand people a curl command, which names no type.
        adoptDetectedType: true,
      }),
    })
    return uploadLinks(file, user)
  } catch (error) {
    await cleanupUncommittedUpload(storage, filePath)
    if (error instanceof AlreadyStored) {
      const { file } = error
      setAuditTarget({ type: 'file', id: file.id, name: file.name })
      return uploadLinks(file, user)
    }
    throw error
  }
}
