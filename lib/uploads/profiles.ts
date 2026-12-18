import { Prisma } from '@prisma/client'

import { getConfig, readConfig } from '@/lib/config'
import { lockRoleChanges, lockUploadProfiles } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { validateOwnedFolderId } from '@/lib/folders/service'
import { HttpError } from '@/lib/http/errors'
import {
  type PermissionSubject,
  hasPermission,
} from '@/lib/permissions/catalog'
import { validateOwnedTagIds } from '@/lib/tags/service'

import {
  accountUploadOptions,
  effectiveUploadRevision,
} from './effective-settings'
import { savedSettings } from './saved-references'
import {
  UPLOAD_DEFAULTS,
  type UploadProfileInput,
  type UploadProfileOptions,
  type UploadProfileUse,
  mergeUploadOptions,
  uploadProfileOptionsSchema,
  uploadRecipe,
} from './schema'

export function profileView(profile: {
  id: string
  name: string
  options: unknown
  updatedAt: Date
}) {
  return {
    id: profile.id,
    name: profile.name,
    options: uploadProfileOptionsSchema.parse(profile.options),
    updatedAt: profile.updatedAt.toISOString(),
  }
}

/** A profile id that isn't one of the account's profiles. */
export class ProfileNotFoundError extends HttpError {
  constructor(message = 'Profile not found.') {
    super(404, message)
    this.name = 'ProfileNotFoundError'
  }
}

/** Uploads and the uploader clients have always named the kind of profile. */
export const missingUploadProfile = () =>
  new ProfileNotFoundError('Upload profile not found.')

/**
 * One of the account's profiles. Any other id throws `missing()`, so each
 * caller keeps the answer its requests have always given.
 */
export async function findOwnedProfile(
  db: Pick<Prisma.TransactionClient, 'uploadProfile'>,
  userId: string,
  id: string,
  missing: () => Error = () => new ProfileNotFoundError()
) {
  const profile = await db.uploadProfile.findFirst({ where: { id, userId } })
  if (!profile) throw missing()
  return profile
}

export async function generatorProfile(
  userId: string,
  selected?: string | null
) {
  if (!selected) return null
  const { id, name } = await findOwnedProfile(
    prisma,
    userId,
    selected,
    missingUploadProfile
  )
  return { id, name }
}

/**
 * A token that still works: not revoked and not expired. Only these count as
 * using a profile.
 */
export const liveToken = (now = new Date()) =>
  ({
    revokedAt: null,
    OR: [{ expiresAt: null }, { expiresAt: { gt: now } }],
  }) satisfies Prisma.ApiTokenWhereInput

export async function listProfiles(user: PermissionSubject & { id: string }) {
  const [profiles, account, bound] = await Promise.all([
    prisma.uploadProfile.findMany({
      where: { userId: user.id },
      orderBy: { name: 'asc' },
    }),
    prisma.user.findUnique({
      where: { id: user.id },
      select: {
        defaultUploadProfileId: true,
        randomizeFileUrls: true,
        defaultFileExpiration: true,
        defaultFileExpirationAction: true,
      },
    }),
    // What keeps a profile's settings when it is deleted, so the page can
    // say so first.
    prisma.apiToken.findMany({
      where: { userId: user.id, profileId: { not: null }, ...liveToken() },
      select: { id: true, name: true, profileId: true },
      orderBy: [{ name: 'asc' }, { id: 'asc' }],
    }),
  ])
  if (!account) throw new HttpError(401, 'Account no longer exists.')
  const usedBy = new Map<string, UploadProfileUse[]>()
  for (const { id, name, profileId } of bound) {
    if (!profileId) continue
    usedBy.set(profileId, [...(usedBy.get(profileId) ?? []), { id, name }])
  }
  const accountOptions = accountUploadOptions(account, await getConfig())
  const canShare = hasPermission(user, 'files.share')
  const selected = profiles.find(
    (profile) => profile.id === account.defaultUploadProfileId
  )
  const effective = mergeUploadOptions(
    accountOptions,
    selected ? uploadProfileOptionsSchema.parse(selected.options) : {},
    {}
  )
  return {
    profiles: profiles.map((profile) => {
      const view = profileView(profile)
      return {
        ...view,
        effectiveRevision: effectiveUploadRevision(
          user.id,
          profile.id,
          accountOptions,
          view.options,
          canShare
        ),
        usedBy: usedBy.get(profile.id) ?? [],
      }
    }),
    defaultProfileId: account.defaultUploadProfileId,
    accountOptions,
    canShare,
    effective,
  }
}

/**
 * Runs before a profile write, with the role lock and the account's profiles
 * held, and throws to refuse it: a caller with rules of its own judges the
 * state the write will change, and the roles, which no other write can
 * change before it commits.
 */
export type ProfileCheck = (tx: Prisma.TransactionClient) => Promise<void>

/** `checked` says the change runs a `ProfileCheck`, which needs the role lock. */
function changeProfiles<T>(
  userId: string,
  change: (tx: Prisma.TransactionClient) => Promise<T>,
  checked = false
) {
  return prisma.$transaction(async (tx) => {
    // The role lock goes before row locks.
    if (checked) await lockRoleChanges(tx)
    await lockUploadProfiles(tx, userId)
    return change(tx)
  })
}

/**
 * Saved settings whose tags and folder are the account's own, as a profile
 * or a token stores them. The caller holds `lockUploadProfiles`, which
 * deleting a tag or a folder takes too, so neither can go while these
 * settings are being saved with it.
 */
export async function withOwnedReferences(
  tx: Prisma.TransactionClient,
  userId: string,
  options: UploadProfileOptions
): Promise<UploadProfileOptions> {
  if (options.folderId)
    await validateOwnedFolderId(userId, options.folderId, tx)
  return options.tagIds
    ? {
        ...options,
        tagIds: await validateOwnedTagIds(userId, options.tagIds, tx),
      }
    : options
}

type Tx = Prisma.TransactionClient

/** The caller holds `lockUploadProfiles`. */
async function createIn(
  tx: Tx,
  userId: string,
  { name, options }: UploadProfileInput
) {
  return tx.uploadProfile.create({
    data: {
      userId,
      name,
      options: await withOwnedReferences(tx, userId, options),
    },
  })
}

/** The caller holds `lockUploadProfiles`; null when the profile left `revision`. */
async function updateIn(
  tx: Tx,
  userId: string,
  id: string,
  revision: string,
  { name, options }: UploadProfileInput
) {
  const revisionDate = new Date(revision)
  if (Number.isNaN(revisionDate.getTime())) return null
  const result = await tx.uploadProfile.updateMany({
    where: { id, userId, updatedAt: revisionDate },
    data: { name, options: await withOwnedReferences(tx, userId, options) },
  })
  if (!result.count) return null
  return tx.uploadProfile.findUniqueOrThrow({ where: { id } })
}

/** The caller holds `lockUploadProfiles`. */
async function setDefaultIn(tx: Tx, userId: string, profileId: string | null) {
  if (profileId) await findOwnedProfile(tx, userId, profileId)
  await tx.user.update({
    where: { id: userId },
    data: { defaultUploadProfileId: profileId },
  })
}

/** The caller holds `lockUploadProfiles`. Leaves another default alone. */
async function clearDefaultIn(tx: Tx, userId: string, id: string) {
  await tx.user.updateMany({
    where: { id: userId, defaultUploadProfileId: id },
    data: { defaultUploadProfileId: null },
  })
}

const staleProfile = () =>
  new HttpError(409, 'Profile changed or was removed. Reload it before saving.')

export async function createProfile(userId: string, input: UploadProfileInput) {
  return profileView(
    await changeProfiles(userId, (tx) => createIn(tx, userId, input))
  )
}

/** Saves only while the profile is at `revision`, the `updatedAt` its editor loaded. */
export async function updateProfile(
  userId: string,
  id: string,
  revision: string,
  input: UploadProfileInput
) {
  const profile = await changeProfiles(userId, (tx) =>
    updateIn(tx, userId, id, revision, input)
  )
  if (!profile) throw staleProfile()
  return profileView(profile)
}

/**
 * Creates a profile (`id` null) or saves one, and makes it the default or
 * stops it being the default, in one transaction, so a refusal of either
 * leaves both as they were. A profile with an `id` is refused as stale
 * unless it is still at `revision`, when one is given, even when nothing
 * about it changes; `input` left out leaves its fields as they are, and
 * changing them needs a `revision`. `makeDefault` left out leaves the
 * default alone. `check` runs once the profile is known to be current and
 * before anything is written. Answers the profile and the default after.
 */
export async function saveProfileAndDefault(
  userId: string,
  save: {
    id: string | null
    revision?: string
    input?: UploadProfileInput
    makeDefault?: boolean
  },
  check?: ProfileCheck
) {
  return changeProfiles(
    userId,
    async (tx) => {
      if (save.id && save.revision !== undefined) {
        const current = await tx.uploadProfile.findFirst({
          where: { id: save.id, userId },
          select: { updatedAt: true },
        })
        if (current?.updatedAt.getTime() !== new Date(save.revision).getTime())
          throw staleProfile()
      }
      await check?.(tx)
      const profile = !save.id
        ? await createIn(tx, userId, save.input!)
        : save.input
          ? await updateIn(tx, userId, save.id, save.revision!, save.input)
          : await findOwnedProfile(tx, userId, save.id)
      if (!profile) throw staleProfile()
      if (save.makeDefault) await setDefaultIn(tx, userId, profile.id)
      else if (save.makeDefault === false)
        await clearDefaultIn(tx, userId, profile.id)
      const { defaultUploadProfileId } = await tx.user.findUniqueOrThrow({
        where: { id: userId },
        select: { defaultUploadProfileId: true },
      })
      return {
        profile: profileView(profile),
        defaultId: defaultUploadProfileId,
      }
    },
    Boolean(check)
  )
}

const SETTING_KEYS = Object.keys(uploadProfileOptionsSchema.shape)

/** The settings a stored value saves, as stored: nothing else it may hold. */
function storedSettings(value: Prisma.JsonValue | null): Prisma.JsonObject {
  const saved = savedSettings(value) ?? {}
  return Object.fromEntries(
    SETTING_KEYS.filter((key) => key in saved).map((key) => [key, saved[key]])
  )
}

/**
 * What the account's own settings give for each setting its default profile
 * saves. A profile that leaves a setting out uploads with the account's own,
 * never with the default profile's, so a token that leaves a profile for the
 * default needs these to keep uploading as it did.
 */
async function accountOverDefaultIn(
  tx: Tx,
  userId: string
): Promise<Prisma.JsonObject> {
  const account = await tx.user.findUnique({
    where: { id: userId },
    select: {
      defaultUploadProfileId: true,
      randomizeFileUrls: true,
      defaultFileExpiration: true,
      defaultFileExpirationAction: true,
    },
  })
  const fallback = account?.defaultUploadProfileId
    ? await tx.uploadProfile.findFirst({
        where: { id: account.defaultUploadProfileId, userId },
        select: { options: true },
      })
    : null
  if (!account || !fallback) return {}
  const own: Prisma.JsonObject = {
    ...UPLOAD_DEFAULTS,
    ...accountUploadOptions(account, await readConfig(tx)),
  }
  return Object.fromEntries(
    Object.keys(storedSettings(fallback.options)).map((key) => [key, own[key]])
  )
}

/**
 * Hands a deleted profile's settings to the tokens bound to it, so each goes
 * on uploading exactly as it did: its own settings stay over the profile's,
 * and a token without any takes the profile's. Where the profile left a
 * setting to the account and the default profile saves one, the token keeps
 * the account's. Every bound token ends with settings of its own, which
 * still fix what it uploads with, so deleting a profile never lets a token
 * choose more than it could, or publish more. The caller holds
 * `lockUploadProfiles`, which every write of a token's profile or settings
 * takes too, and has already taken the profile out of the default.
 */
async function handSettingsToTokensIn(
  tx: Tx,
  userId: string,
  profile: { id: string; options: Prisma.JsonValue }
) {
  const tokens = await tx.apiToken.findMany({
    where: { userId, profileId: profile.id },
    select: { id: true, uploadOptions: true },
  })
  if (!tokens.length) return
  const kept = {
    ...(await accountOverDefaultIn(tx, userId)),
    ...storedSettings(profile.options),
  }
  for (const { id, uploadOptions } of tokens)
    // react-doctor-disable-next-line react-doctor/async-await-in-loop -- updates run inside the transaction, which runs one query at a time
    await tx.apiToken.update({
      where: { id },
      data: {
        profileId: null,
        uploadOptions: { ...kept, ...storedSettings(uploadOptions) },
      },
    })
}

/**
 * Answers whether a profile was deleted; false for one that was not there.
 * The tokens bound to it keep its settings as their own. A token that names
 * a profile deleted before tokens kept anything stays as it is, and its
 * uploads stay refused.
 */
export async function deleteProfile(
  userId: string,
  id: string,
  check?: ProfileCheck
): Promise<boolean> {
  return changeProfiles(
    userId,
    async (tx) => {
      await check?.(tx)
      await clearDefaultIn(tx, userId, id)
      const profile = await tx.uploadProfile.findFirst({
        where: { id, userId },
        select: { id: true, options: true },
      })
      // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- the row is read before it is deleted, in one transaction
      const { count } = await tx.uploadProfile.deleteMany({
        where: { id, userId },
      })
      if (count && profile) await handSettingsToTokensIn(tx, userId, profile)
      return count > 0
    },
    Boolean(check)
  )
}

/** The profile uploads use when they select none; null for account settings only. */
export async function setDefaultProfile(
  userId: string,
  profileId: string | null
) {
  await changeProfiles(userId, (tx) => setDefaultIn(tx, userId, profileId))
}

export async function profileRecipe(userId: string, id: string) {
  return uploadRecipe(profileView(await findOwnedProfile(prisma, userId, id)))
}
