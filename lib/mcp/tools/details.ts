import type { Prisma } from '@prisma/client'
import * as z from 'zod'

import { getFilesExpirationInfo } from '@/lib/files/expiry'
import { fileListItem, fileListSelect } from '@/lib/files/gallery-navigation'
import { fileUrls } from '@/lib/files/urls'

import { compact } from '../results'
import {
  type FileRow,
  accountFolders,
  fileRow,
  fileRowSchema,
  folderPathMap,
  sizeBytes,
} from './shared'

/** Whether Flare has read text from an image. */
const imageText = (file: {
  mimeType: string
  ocrText: string | null
  isOcrProcessed: boolean
}) =>
  file.mimeType.startsWith('image/')
    ? file.ocrText
      ? ('available' as const)
      : file.isOcrProcessed
        ? ('none' as const)
        : ('pending' as const)
    : undefined

/** Everything Flare records about a file. */
export const fileDetailsSchema = fileRowSchema.extend({
  is_paste: z.boolean().optional(),
  image_text: z
    .enum(['available', 'none', 'pending'])
    .optional()
    .describe('Whether Flare has read text from this image'),
  raw_url: z.string().describe('The bytes, shown in the browser'),
  download_url: z.string().describe('The bytes, as a download'),
})
export type FileDetails = z.infer<typeof fileDetailsSchema>

/** What `ownDetails` reads of a file. */
export const ownSelect = {
  ...fileListSelect,
  userId: true,
  isPaste: true,
  isOcrProcessed: true,
  ocrText: true,
  uploadedByAgent: true,
} satisfies Prisma.FileSelect

/** The full path of each of the account's folders, by ID. */
export const folderPaths = async (userId: string) =>
  folderPathMap(await accountFolders(userId))

/** The details of the account's own files, in the order given. */
export async function ownDetails(
  files: readonly Prisma.FileGetPayload<{ select: typeof ownSelect }>[],
  folders: ReadonlyMap<string, string>,
  origin: string
): Promise<FileDetails[]> {
  const expirations = await getFilesExpirationInfo(files.map(({ id }) => id))
  return files.map((file) => {
    const urls = fileUrls(file, { origin })
    return compact({
      ...fileRow(
        fileListItem(file, expirations.get(file.id) ?? null),
        origin,
        folders
      ),
      uploaded_by_agent: file.uploadedByAgent || undefined,
      is_paste: file.isPaste || undefined,
      image_text: imageText(file),
      raw_url: urls.raw,
      download_url: urls.download,
    })
  })
}

/** What a moderator's row shows of a file, besides whether it has a password. */
const listedSelect = {
  id: true,
  name: true,
  userId: true,
  urlPath: true,
  mimeType: true,
  size: true,
  uploadedAt: true,
  visibility: true,
} satisfies Prisma.FileSelect

/** What `moderatedDetails` reads of a file. */
export const moderatedSelect = {
  ...listedSelect,
  password: true,
  isPaste: true,
  isOcrProcessed: true,
  ocrText: true,
} satisfies Prisma.FileSelect

/**
 * What a moderator's listing shows of a file: the owner's folders, tags,
 * counts and expiry stay the owner's.
 */
export const moderatedRow = (
  file: Omit<
    Prisma.FileGetPayload<{ select: typeof listedSelect }>,
    'userId'
  > & { hasPassword: boolean },
  origin: string
): FileRow =>
  compact({
    id: file.id,
    name: file.name,
    type: file.mimeType,
    size_bytes: sizeBytes(file.size),
    uploaded_at: file.uploadedAt.toISOString(),
    visibility:
      file.visibility === 'PRIVATE'
        ? ('private' as const)
        : ('public' as const),
    has_password: file.hasPassword || undefined,
    url: fileUrls(file, { origin }).page,
  })

/** A moderator's row of a file, with its links. */
export function moderatedDetails(
  file: Prisma.FileGetPayload<{ select: typeof moderatedSelect }>,
  origin: string
): FileDetails {
  const urls = fileUrls(file, { origin })
  return compact({
    ...moderatedRow({ ...file, hasPassword: Boolean(file.password) }, origin),
    is_paste: file.isPaste || undefined,
    image_text: imageText(file),
    raw_url: urls.raw,
    download_url: urls.download,
  })
}
