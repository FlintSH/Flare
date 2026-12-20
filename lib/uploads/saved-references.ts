import type { Prisma } from '@prisma/client'

// Upload profiles and tokens save the IDs of tags and of a folder. Deleting
// one of those takes it out of everything that saved it, so the settings stay
// usable. Kept apart from profiles.ts, which checks folders through the
// folder service: that service deletes folders and calls this.

type Tx = Pick<Prisma.TransactionClient, 'uploadProfile' | 'apiToken'>
type Saved = Prisma.JsonObject

/** Saved settings without the reference, or null when they never held it. */
type Forget = (saved: Saved) => Saved | null

/** A stored set of settings, or null for a value that is none. */
export function savedSettings(value: Prisma.JsonValue | null): Saved | null {
  return value && typeof value === 'object' && !Array.isArray(value)
    ? value
    : null
}

/**
 * Rewrites the account's profiles and tokens that `forget` changes, leaving
 * their other settings as saved. A profile it changes gets a new revision, so
 * an editor open on it reloads before saving. A token keeps settings of its
 * own even when none is left in them: it goes on uploading with the default
 * and no request can change that, so deleting a tag or a folder never lets a
 * token choose more than it could.
 */
async function forgetEverywhere(tx: Tx, userId: string, forget: Forget) {
  const profiles = await tx.uploadProfile.findMany({
    where: { userId },
    select: { id: true, options: true },
  })
  for (const { id, options } of profiles) {
    const saved = savedSettings(options)
    const next = saved && forget(saved)
    if (!next) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- updates run inside the transaction, which runs one query at a time
    await tx.uploadProfile.update({ where: { id }, data: { options: next } })
  }
  const tokens = await tx.apiToken.findMany({
    where: { userId },
    select: { id: true, uploadOptions: true },
  })
  for (const { id, uploadOptions } of tokens) {
    const saved = savedSettings(uploadOptions)
    const next = saved && forget(saved)
    if (!next) continue
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- updates run inside the transaction, which runs one query at a time
    await tx.apiToken.update({ where: { id }, data: { uploadOptions: next } })
  }
}

/**
 * Takes a deleted tag out of the profiles and tokens that select it. Run it
 * in the transaction that deletes the tag, after `lockUploadProfiles`.
 */
export async function removeTagFromSavedSettings(
  tx: Tx,
  userId: string,
  tagId: string
) {
  await forgetEverywhere(tx, userId, (saved) =>
    Array.isArray(saved.tagIds) && saved.tagIds.includes(tagId)
      ? {
          ...saved,
          tagIds: saved.tagIds.filter((selected) => selected !== tagId),
        }
      : null
  )
}

/**
 * Takes a deleted folder out of the profiles and tokens that file uploads in
 * it: their uploads then go where the layer below says, or in no folder. Run
 * it in the transaction that deletes the folder, which holds the account's
 * row lock, as every write to those settings does.
 */
export async function removeFolderFromSavedSettings(
  tx: Tx,
  userId: string,
  folderIds: ReadonlySet<string>
) {
  await forgetEverywhere(tx, userId, (saved) => {
    if (typeof saved.folderId !== 'string' || !folderIds.has(saved.folderId))
      return null
    const { folderId: _removed, ...rest } = saved
    return rest
  })
}
