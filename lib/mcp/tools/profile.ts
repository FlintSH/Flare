import * as z from 'zod'

import { setAuditTarget } from '@/lib/audit'
import { imageType } from '@/lib/customization/image'
import { savePersonalAppearance } from '@/lib/customization/personal'
import {
  personalAppearanceSchema,
  readPersonalAppearance,
} from '@/lib/customization/schema'
import { prisma } from '@/lib/database/prisma'
import {
  EMBED_LIMITS,
  EMBED_MODES,
  type PersonalEmbed,
} from '@/lib/embeds/defaults'
import { personalEmbedsAllowed, savePersonalEmbed } from '@/lib/embeds/personal'
import { personalEmbedSchema, readPersonalEmbed } from '@/lib/embeds/schema'
import { EMBED_PLACEHOLDERS } from '@/lib/embeds/template'
import { expiryPassed } from '@/lib/files/expiry-notice'
import {
  acquireFileStreamSlot,
  readBoundedStream,
} from '@/lib/files/stream-guard'
import { HttpError } from '@/lib/http/errors'
import { loggers } from '@/lib/logger'
import { getStorageProvider } from '@/lib/storage'
import { AVATAR_POLICY } from '@/lib/storage/avatar-policy'
import {
  StorageTargetChangedError,
  getStorageProviderForTarget,
} from '@/lib/storage/target-provider'
import { parseStorageTarget } from '@/lib/storage/targets'
import { tokenFixesUploads } from '@/lib/uploads/options'
import { removeOwnAvatar, uploadAvatar } from '@/lib/users/avatar'
import {
  accountToEdit,
  profileSettingsSchema,
  updateProfileSettings,
} from '@/lib/users/profile'
import {
  VANITY_ID_MAX_LENGTH,
  VANITY_ID_MIN_LENGTH,
} from '@/lib/users/public-id-rules'
import { formatBytes } from '@/lib/utils/size'

import type { AgentPrincipal } from '../auth'
import { compact } from '../results'
import { type ToolContext, ToolError, defineTool } from '../tool'
import {
  fileReference,
  ownFile,
  sentence,
  serviceInput,
  sizeBytes,
} from './shared'

const logger = loggers.api

export const EXPIRY = {
  never: 'DISABLED',
  hour: 'HOUR',
  day: 'DAY',
  week: 'WEEK',
  month: 'MONTH',
} as const
export const EXPIRY_ACTION = {
  delete: 'DELETE',
  make_private: 'SET_PRIVATE',
} as const

export const expiry = z.enum(['never', 'hour', 'day', 'week', 'month'])
export const expiryAction = z.enum(['delete', 'make_private'])
const themeMode = personalAppearanceSchema.shape.themeMode.unwrap()

/** The tool's word for a stored value, such as `week` for `WEEK`. */
export function wordFor<Word extends string>(
  words: Record<Word, string>,
  stored: string
): Word {
  return (Object.keys(words) as Word[]).find((word) => words[word] === stored)!
}

const named = (values: readonly string[]) =>
  values.map((value) => `\`${value}\``).join(', ')

/**
 * Why a named token's upload settings are fixed, and the connection to use
 * in its place, as a refusal says them; null for a connection that chooses
 * its own. A token bound to an upload profile, or one that carries upload
 * settings of its own, uploads with settings it did not choose, so no tool
 * lets it change what decides how uploads behave.
 */
export async function fixedUploads({
  user,
}: AgentPrincipal): Promise<{ why: string; instead: string } | null> {
  const token = user.apiToken
  if (!token || !tokenFixesUploads(token)) return null
  const id = token.profileId
  if (!id)
    return {
      why: "This token's upload settings are fixed",
      instead: 'a connection whose upload settings are not fixed',
    }
  const profile = await prisma.uploadProfile.findFirst({
    where: { id, userId: user.id },
    select: { name: true },
  })
  // A profile deleted since has only its ID left to go by.
  return {
    why: `This token is bound to the upload profile ${profile ? `"${profile.name}"` : id}`,
    instead: 'a connection that is not bound to a profile',
  }
}

/** The longest display name a call may set; the profile page has no limit. */
const NAME_MAX_LENGTH = 200

const AVATAR_RULE = `An avatar is a PNG, JPEG, GIF or WebP image of at most ${formatBytes(AVATAR_POLICY.maxBytes)}.`

export const PLACEHOLDERS = EMBED_PLACEHOLDERS.map(
  ({ key }) => `{{${key}}}`
).join(', ')

/** The embed settings as the tool names them, beside the fields they save. */
const EMBED_FIELDS = {
  mode: 'mode',
  design: 'design',
  site_name: 'siteName',
  author: 'author',
  title: 'title',
  description: 'description',
  color: 'color',
} as const satisfies Record<string, keyof PersonalEmbed>
type EmbedArgument = keyof typeof EMBED_FIELDS

/** An embed as the embed route reads it, refused in the tool's own words. */
const checkedEmbed = (embed: object): PersonalEmbed =>
  serviceInput(
    personalEmbedSchema,
    embed,
    Object.fromEntries(
      Object.entries(EMBED_FIELDS).map(([argument, field]) => [
        field,
        `embed.${argument}`,
      ])
    )
  )

const embedLine = (limit: number, what: string) =>
  z.string().max(limit).optional().describe(what)

const embedInput = z.strictObject({
  mode: z
    .enum(['inherit', ...EMBED_MODES])
    .optional()
    .describe(
      '`direct` shows an image or video on its own where the app can, `rich` always shows the card, `inherit` follows the instance'
    ),
  design: z
    .enum(['inherit', 'custom'])
    .optional()
    .describe(
      "`custom` replaces the instance's card with the lines below; `inherit` uses the instance's card"
    ),
  site_name: embedLine(EMBED_LIMITS.siteName, 'The small line above the title'),
  author: embedLine(EMBED_LIMITS.author, 'The author line'),
  title: embedLine(EMBED_LIMITS.title, 'The title line'),
  description: embedLine(EMBED_LIMITS.description, 'The text under the title'),
  color: z
    .string()
    .max(7)
    .optional()
    .describe("The card's accent as #rrggbb, or empty for the app's own"),
})

const embedOutput = z.object({
  mode: z.enum(['inherit', ...EMBED_MODES]),
  design: z.enum(['inherit', 'custom']),
  site_name: z.string().optional(),
  author: z.string().optional(),
  title: z.string().optional(),
  description: z.string().optional(),
  color: z.string().optional(),
})

function embedRow(embed: PersonalEmbed): z.infer<typeof embedOutput> {
  // An empty line is one the card leaves off.
  return compact({
    mode: embed.mode,
    design: embed.design,
    site_name: embed.siteName || undefined,
    author: embed.author || undefined,
    title: embed.title || undefined,
    description: embed.description || undefined,
    color: embed.color || undefined,
  })
}

/**
 * The bytes of the account's own image that is to become its avatar. The
 * recorded type and size are checked before anything is read, and no more is
 * read than an avatar may hold. An avatar is served to everyone, so a file
 * that is not is only copied for a connection that may change sharing.
 */
async function avatarImage(
  { principal, request, requireEffect }: ToolContext,
  reference: string
): Promise<Buffer> {
  const file = await ownFile(principal, reference, {
    id: true,
    userId: true,
    name: true,
    mimeType: true,
    size: true,
    path: true,
    storageTarget: true,
    visibility: true,
    password: true,
    uploadOptions: true,
  })
  const { types, maxBytes } = AVATAR_POLICY
  if (!(types as readonly string[]).includes(file.mimeType))
    throw new ToolError(
      `"${file.name}" is ${file.mimeType}, which cannot be an avatar. ${AVATAR_RULE}`
    )
  const tooLarge = (size: string) =>
    new ToolError(
      `"${file.name}" is ${size}, which is too large for an avatar. ${AVATAR_RULE}`
    )
  const recorded = sizeBytes(file.size)
  if (recorded > maxBytes) throw tooLarge(`${recorded} bytes`)
  const notAnImage = new ToolError(
    `"${file.name}" is stored as ${file.mimeType}, but its contents are not such an image. ${AVATAR_RULE}`
  )
  if (!recorded) throw notAnImage
  const hidden =
    file.visibility !== 'PUBLIC' || expiryPassed(file.uploadOptions)
      ? 'private'
      : file.password
        ? 'protected by a password'
        : null
  if (hidden)
    try {
      requireEffect('avatar_private_file')
    } catch (error) {
      if (!(error instanceof ToolError)) throw error
      throw new ToolError(
        `"${file.name}" is ${hidden}, and an avatar is visible to anyone, so making it the avatar needs Change sharing. An image that is public and has no password does not. ${error.message}`,
        'denied'
      )
    }
  let storage
  if (file.storageTarget !== null && file.storageTarget !== undefined) {
    const target = parseStorageTarget(file.storageTarget)
    if (!target)
      throw new ToolError(
        'This file has invalid storage provenance and cannot be read. Ask an administrator to reconcile it.'
      )
    try {
      storage = await getStorageProviderForTarget(target)
    } catch (error) {
      if (error instanceof StorageTargetChangedError)
        throw new ToolError(
          'The storage backend that holds this file is no longer configured.'
        )
      throw error
    }
  } else {
    storage = await getStorageProvider()
  }
  const release = await acquireFileStreamSlot(
    `user:${principal.user.id}`,
    request.signal
  )
  if (release === 'aborted') {
    request.signal.throwIfAborted()
    throw new ToolError('The request was cancelled while reading the avatar.')
  }
  if (release === 'busy')
    throw new ToolError(
      'Too many files are being read right now. Try again shortly.'
    )
  let bytes: Buffer | null
  try {
    // One byte past the limit shows a file larger than its recorded size.
    const stream = await storage.getFileStream(
      file.path,
      { start: 0, end: maxBytes },
      request.signal
    )
    bytes = await readBoundedStream(stream, {
      idleMs: 30_000,
      maxBytes,
      signal: request.signal,
    })
  } finally {
    release()
  }
  if (!bytes) throw tooLarge(`over ${maxBytes} bytes in storage`)
  // The recorded type is what the uploader said; the bytes decide.
  const type = imageType(bytes)
  if (!type || !types.includes(type)) throw notAnImage
  return bytes
}

/** One of the services a call's changes go to, with the arguments it saves. */
type Step = { saves: string[]; apply: () => Promise<unknown> }

/**
 * Applies a call's changes one service after another. Each service saves its
 * own part or nothing, so a failure says which arguments were saved before it
 * and which were not, and the caller can send only the rest again.
 */
async function applyInOrder(steps: readonly Step[]) {
  const saved: string[] = []
  for (const [index, step] of steps.entries()) {
    try {
      await step.apply()
    } catch (error) {
      // The services word their refusals for the person calling them, and
      // the checks they run for the tool word theirs for the agent.
      const checked = error instanceof ToolError ? error : null
      const refusal = error instanceof HttpError ? error : null
      if (!checked && (!refusal || refusal.status >= 500))
        logger.error('MCP tool update_profile failed', error)
      const reason =
        checked || refusal
          ? sentence((checked ?? refusal)!.message)
          : `Flare could not save ${named(step.saves)}.`
      const denied =
        checked?.outcome === 'denied' ||
        refusal?.status === 401 ||
        refusal?.status === 403
      const unsaved = steps.slice(index).flatMap(({ saves }) => saves)
      throw new ToolError(
        saved.length
          ? `${reason} Saved before that: ${named(saved)}. Not saved: ${named(unsaved)}. Call again with only what was not saved.`
          : `${reason} Nothing was changed.`,
        denied ? 'denied' : 'failure'
      )
    }
    saved.push(...step.saves)
  }
}

/** The account's settings, as `update_profile` and `get_account` answer them. */
export const accountSettingsSchema = z.object({
  name: z.string().optional(),
  vanity_id: z.string().optional().describe('Absent when the account has none'),
  randomize_file_urls: z.boolean(),
  default_expiry: expiry,
  default_expiry_action: expiryAction.describe(
    'What a default expiry does; it has no effect while `default_expiry` is never'
  ),
  theme_mode: themeMode,
  embed: embedOutput,
  personal_embeds: z
    .boolean()
    .describe(
      'Whether this instance lets accounts choose their own embed. When false, `embed` is not used and cannot be changed'
    ),
  avatar_url: z.string().optional().describe('Absent without an avatar'),
})
type AccountSettings = z.infer<typeof accountSettingsSchema>

/** The account's settings as they stand; null for an account that is gone. */
export async function readAccountSettings(
  userId: string,
  origin: string
): Promise<AccountSettings | null> {
  const [account, embedsAllowed] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: {
        name: true,
        vanityId: true,
        randomizeFileUrls: true,
        defaultFileExpiration: true,
        defaultFileExpirationAction: true,
        image: true,
        preferences: true,
      },
    }),
    personalEmbedsAllowed(),
  ])
  if (!account) return null
  return compact({
    name: account.name ?? undefined,
    vanity_id: account.vanityId ?? undefined,
    randomize_file_urls: account.randomizeFileUrls,
    default_expiry: wordFor(EXPIRY, account.defaultFileExpiration),
    default_expiry_action: wordFor(
      EXPIRY_ACTION,
      account.defaultFileExpirationAction
    ),
    theme_mode: readPersonalAppearance(account.preferences).themeMode,
    embed: embedRow(readPersonalEmbed(account.preferences)),
    personal_embeds: embedsAllowed,
    // A stored avatar is addressed under this instance; one from a sign-in
    // provider or object storage is a full URL already.
    avatar_url: account.image
      ? account.image.startsWith('/')
        ? `${origin}${account.image}`
        : account.image
      : undefined,
  })
}

const BOUND_CANNOT_SET =
  'A token bound to an upload profile, or with upload settings of its own, cannot set this'
export const EXPIRY_NEEDS =
  'Every other value needs a connection that may delete files and may change sharing: an upload can name either action itself and then takes this length'
export const ACTION_NEEDS =
  '`delete` needs a connection that may delete files and `make_private` one that may change sharing'

/**
 * Refuses a call that sets an expiry for later uploads without what the
 * expiry can do. An upload can name an action of its own and take the saved
 * length, so a length needs both effects. So does null, which takes a
 * setting out of a profile and leaves it to the account.
 */
export function requireExpiry(
  { requireEffect }: ToolContext,
  effects: Record<keyof typeof EXPIRY_ACTION, string>,
  length: keyof typeof EXPIRY | null | undefined,
  action: keyof typeof EXPIRY_ACTION | null | undefined
) {
  const both = (length !== undefined && length !== 'never') || action === null
  if (both || action === 'delete') requireEffect(effects.delete)
  if (both || action === 'make_private') requireEffect(effects.make_private)
}

/** What decides how uploads behave, which a token bound to a profile may not set. */
const UPLOAD_DEFAULT_ARGUMENTS = [
  'randomize_file_urls',
  'default_expiry',
  'default_expiry_action',
] as const

const updateProfileTool = defineTool({
  name: 'update_profile',
  description: `Change this account's own settings: display name, vanity ID, default upload settings, theme, link embed and avatar. Arguments left out stay as they are. Changing or removing the vanity ID breaks links that use the old one, a default expiry deletes or makes private every later upload that sets none, and the avatar is public. The email address, the password, passkeys and everything else about signing in cannot be changed here: the owner does that on Flare's Profile page. Everything is checked before anything is saved; if a part still fails to save, the error says what was saved and what was not. get_account reads the current values.`,
  input: z.strictObject({
    name: z
      .string()
      .trim()
      .min(1)
      .max(NAME_MAX_LENGTH)
      .optional()
      .describe('The display name'),
    vanity_id: z
      .string()
      .max(64)
      .nullable()
      .optional()
      .describe(
        `A second address for the account's share links, /vanity_id/filename: ${VANITY_ID_MIN_LENGTH} to ${VANITY_ID_MAX_LENGTH} letters, digits and inner hyphens, not used by another account. null removes it`
      ),
    randomize_file_urls: z
      .boolean()
      .optional()
      .describe(
        `Give later uploads random names in their links. ${BOUND_CANNOT_SET}`
      ),
    default_expiry: expiry
      .optional()
      .describe(
        `How long later uploads last when they set no expiry. \`never\` turns the default off and needs nothing more. ${EXPIRY_NEEDS}. ${BOUND_CANNOT_SET}`
      ),
    default_expiry_action: expiryAction
      .optional()
      .describe(
        `What happens to an upload when its default expiry runs out: it is deleted permanently, or made private. ${ACTION_NEEDS}, also while the default is off. ${BOUND_CANNOT_SET}`
      ),
    theme_mode: themeMode
      .optional()
      .describe('`inherit` follows the instance; `system` follows the device'),
    embed: embedInput
      .optional()
      .describe(
        `How the account's links preview in chat apps. Fields left out stay as saved, and an empty string clears a line. The lines may use ${PLACEHOLDERS}. Refused on an instance that uses one embed for every account`
      ),
    avatar_file: fileReference
      .nullable()
      .optional()
      .describe(
        `An image among this account's files to copy as the avatar: its ID, share URL or /user/name path. null removes the avatar. ${AVATAR_RULE} The avatar is public, so choosing one needs a connection that may read file contents, and for a file that is private or has a password one that may change sharing too`
      ),
  }),
  output: accountSettingsSchema,
  async run(args, context) {
    const { principal, origin, requireEffect } = context
    const userId = principal.user.id
    const given = (Object.keys(args) as (keyof typeof args)[]).filter(
      (key) => args[key] !== undefined
    )
    if (!given.length)
      throw new ToolError(
        'Nothing to change. Give at least one of `name`, `vanity_id`, `randomize_file_urls`, `default_expiry`, `default_expiry_action`, `theme_mode`, `embed` or `avatar_file`.'
      )
    setAuditTarget({
      type: 'user',
      id: userId,
      name: principal.name ?? undefined,
    })

    // Every refusal comes before the first change, so a denied or invalid
    // call leaves the account as it was.
    if (args.theme_mode !== undefined) requireEffect('theme_mode')
    if (args.embed !== undefined) requireEffect('embed')
    // Choosing an avatar reads a file; removing one reads nothing.
    if (typeof args.avatar_file === 'string') requireEffect('avatar_file')
    const defaults = UPLOAD_DEFAULT_ARGUMENTS.filter(
      (argument) => args[argument] !== undefined
    )
    const fixed = defaults.length ? await fixedUploads(principal) : null
    if (fixed)
      throw new ToolError(
        `${fixed.why}, so it cannot change ${named(defaults)}, which ${defaults.length > 1 ? 'decide' : 'decides'} how uploads behave. Leave ${defaults.length > 1 ? 'them' : 'it'} out, or use ${fixed.instead}.`,
        'denied'
      )
    requireExpiry(
      context,
      {
        delete: 'default_expiry_delete',
        make_private: 'default_expiry_make_private',
      },
      args.default_expiry,
      args.default_expiry_action
    )
    const account = await accountToEdit(userId)

    const settings = serviceInput(profileSettingsSchema, {
      name: args.name,
      vanityId: args.vanity_id,
      randomizeFileUrls: args.randomize_file_urls,
      defaultFileExpiration: args.default_expiry && EXPIRY[args.default_expiry],
      defaultFileExpirationAction:
        args.default_expiry_action && EXPIRY_ACTION[args.default_expiry_action],
    })

    let embed: Partial<PersonalEmbed> | undefined
    if (args.embed !== undefined) {
      if (!(await personalEmbedsAllowed()))
        throw new ToolError(
          'This instance uses one embed for every account, so `embed` cannot be changed. Leave `embed` out; an administrator can allow personal embeds in the instance appearance settings.',
          'denied'
        )
      embed = Object.fromEntries(
        (Object.keys(EMBED_FIELDS) as EmbedArgument[])
          .filter((argument) => args.embed![argument] !== undefined)
          .map((argument) => [EMBED_FIELDS[argument], args.embed![argument]])
      )
      // Checked here against the embed as read, so a bad line is refused
      // before anything is saved; saved below onto the embed as it stands.
      checkedEmbed({ ...readPersonalEmbed(account.preferences), ...embed })
    }

    const avatar =
      typeof args.avatar_file === 'string'
        ? await avatarImage(context, args.avatar_file)
        : args.avatar_file

    const settingsGiven = given.filter((key) =>
      [
        'name',
        'vanity_id',
        'randomize_file_urls',
        'default_expiry',
        'default_expiry_action',
      ].includes(key)
    )
    const steps: Step[] = []
    // First what is most likely to be refused late: a vanity ID is only
    // known to be free once it is claimed.
    if (settingsGiven.length)
      steps.push({
        saves: settingsGiven,
        apply: () => updateProfileSettings(account, settings),
      })
    if (avatar !== undefined)
      steps.push({
        saves: ['avatar_file'],
        apply: () =>
          avatar === null
            ? removeOwnAvatar(userId)
            : uploadAvatar(userId, avatar),
      })
    if (args.theme_mode !== undefined)
      steps.push({
        saves: ['theme_mode'],
        apply: () =>
          savePersonalAppearance(userId, { themeMode: args.theme_mode! }),
      })
    if (embed)
      steps.push({
        saves: ['embed'],
        apply: () =>
          savePersonalEmbed(userId, (current) =>
            checkedEmbed({ ...current, ...embed })
          ),
      })
    await applyInOrder(steps)

    const settled = await readAccountSettings(userId, origin)
    if (!settled)
      throw new ToolError(
        'The account no longer exists, so its settings cannot be read back.'
      )
    return { structured: settled }
  },
})

export const profileTools = [updateProfileTool]
