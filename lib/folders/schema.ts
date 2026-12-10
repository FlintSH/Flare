import { z } from 'zod'

import { BATCH_LIMIT } from '@/lib/library/contract'
import {
  PLAIN_NAME_MESSAGE,
  isPlainName,
  nameSchema,
} from '@/lib/library/names'

export const FOLDER_NAME_MAX_LENGTH = 80

export const folderNameSchema = z
  .string()
  // Folder names have always refused control characters as typed, so a tab or
  // line break fails here where a tag name turns it into a space.
  .refine(isPlainName, PLAIN_NAME_MESSAGE)
  .pipe(nameSchema('folder', FOLDER_NAME_MAX_LENGTH))
  .refine(
    (name) => !/[\\/]/.test(name) && name !== '.' && name !== '..',
    'Choose a name without slashes; "." and ".." are reserved.'
  )

export const folderIdSchema = z.string().min(1).max(128)

export const folderInputSchema = z.strictObject({
  name: folderNameSchema,
  parentId: folderIdSchema.nullable().default(null),
})

export const folderUpdateSchema = z
  .strictObject({
    name: folderNameSchema.optional(),
    sharing: z.boolean().optional(),
    /** The folder to move it into; null moves it to the top level. */
    parentId: folderIdSchema.nullable().optional(),
  })
  .refine(
    (input) =>
      input.name !== undefined ||
      input.sharing !== undefined ||
      input.parentId !== undefined,
    'Choose a name, a parent folder or a sharing setting to update.'
  )

export const fileFoldersInputSchema = z.strictObject({
  fileIds: z.array(folderIdSchema).min(1).max(BATCH_LIMIT),
  folderId: folderIdSchema.nullable(),
})

export const ENSURE_FOLDERS_MAX_PATHS = 500
export const ENSURE_FOLDERS_MAX_DEPTH = 32

export const ensureFoldersInputSchema = z.strictObject({
  parentId: folderIdSchema.nullable().default(null),
  paths: z
    .array(
      z.array(z.string().min(1).max(255)).min(1).max(ENSURE_FOLDERS_MAX_DEPTH)
    )
    .min(1)
    .max(ENSURE_FOLDERS_MAX_PATHS),
})

export type FolderInput = z.infer<typeof folderInputSchema>
export type FolderUpdate = z.infer<typeof folderUpdateSchema>
export type EnsureFoldersInput = z.infer<typeof ensureFoldersInputSchema>

export interface FolderView {
  id: string
  name: string
  parentId: string | null
  fileCount: number
  shareToken: string | null
}
