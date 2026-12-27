import type { Prisma } from '@prisma/client'

/** Owner, shared and moderator reads must compare the same source fields. */
export const sourceSelect = {
  id: true,
  userId: true,
  name: true,
  path: true,
  size: true,
  mimeType: true,
  storageTarget: true,
} satisfies Prisma.FileSelect
export type SourceFile = Prisma.FileGetPayload<{ select: typeof sourceSelect }>

export const sharedSourceSelect = {
  ...sourceSelect,
  visibility: true,
  password: true,
  uploadOptions: true,
} satisfies Prisma.FileSelect

/** Recheck the stored bytes and the metadata used to interpret or name them. */
export function sameArchiveSource(a: SourceFile, b: SourceFile) {
  return (
    a.path === b.path &&
    a.size === b.size &&
    a.name === b.name &&
    a.mimeType === b.mimeType &&
    JSON.stringify(a.storageTarget) === JSON.stringify(b.storageTarget)
  )
}
