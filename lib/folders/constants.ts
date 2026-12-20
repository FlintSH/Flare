/**
 * Folder constants and view types, apart from the Zod schemas in `schema.ts`,
 * so client routes don't bundle the validator.
 */

export const FOLDER_NAME_MAX_LENGTH = 80
export const ENSURE_FOLDERS_MAX_PATHS = 500
export const ENSURE_FOLDERS_MAX_DEPTH = 32

export interface FolderView {
  id: string
  name: string
  parentId: string | null
  fileCount: number
  shareToken: string | null
}
