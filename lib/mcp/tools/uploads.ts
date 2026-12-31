import { fileTypeFromBuffer } from 'file-type'
import * as z from 'zod'

import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { hashFilePassword } from '@/lib/files/password-hash'
import { FILE_PASSWORD_MIN_LENGTH } from '@/lib/files/password-rules'
import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { uploadLimiter } from '@/lib/security/rate-limit'
import { listTags } from '@/lib/tags/manage'
import { uploadCapacity } from '@/lib/uploads/capacity'
import {
  PROFILE_TAG_LIMIT,
  TYPE_CHECK_BYTES,
  definedEntries,
} from '@/lib/uploads/defaults'
import { directUpload } from '@/lib/uploads/direct'
import { uploadDisplayName } from '@/lib/uploads/display-name'
import {
  UploadError,
  resolveUploadOptions,
  tokenFixesUploads,
  tokenUploadOptions,
} from '@/lib/uploads/options'
import {
  type UploadRequestOptions,
  uploadProfileOptionsSchema,
} from '@/lib/uploads/schema'
import { isoDateTimeWithOffset } from '@/lib/utils/iso-datetime'
import { formatBytes } from '@/lib/utils/size'

import type { AgentPrincipal } from '../auth'
import { TOOL_CATALOG, type ToolName } from '../catalog'
import { PART_BYTES, partsCommand } from '../parts'
import { credentialHolds } from '../publish-check'
import { compact } from '../results'
import { type ToolContext, ToolError, defineTool } from '../tool'
import { UPLOAD_HOLD_HOURS, UPLOAD_MINUTES, createUploadUrl } from '../transfer'
import { EXPIRY, EXPIRY_ACTION, expiry, expiryAction } from './profile'
import {
  VISIBILITY,
  accountFolders,
  isNone,
  namedFolder,
  newFileSchema,
  pickFolder,
  pickProfile,
  pickTags,
  visibility,
} from './shared'

/** The most text one call carries, and the most binary data once decoded. */
const MAX_TEXT_BYTES = 256 * 1024
const MAX_BASE64_BYTES = 64 * 1024

/**
 * A bare MIME type. The characters are held to what real types use, because
 * `create_upload_url` writes the value into a shell command.
 */
const mimeType = z
  .string()
  .max(120)
  .regex(
    /^[A-Za-z0-9][A-Za-z0-9.+_-]*\/[A-Za-z0-9][A-Za-z0-9.+_-]*$/,
    'A MIME type looks like image/png, without parameters.'
  )

const filename = z.string().min(1).max(255)

/** What every upload tool lets the caller choose about the new file. */
const optionFields = {
  visibility: visibility
    .optional()
    .describe('Who can open the link; private means only the owner'),
  password: z
    .string()
    .max(200)
    .optional()
    .describe(
      `Ask visitors for this password, at least ${FILE_PASSWORD_MIN_LENGTH} characters`
    ),
  expires_at: z
    .string()
    .max(40)
    .optional()
    .describe(
      'When the file expires: an ISO 8601 time with offset, such as 2026-12-01T09:00:00Z'
    ),
  expires_in: expiry
    .optional()
    .describe(
      'Expire this long after the upload, in place of `expires_at`; `never` turns off a default expiry'
    ),
  expiry_action: expiryAction
    .optional()
    .describe('What happens when the file expires'),
  folder: z
    .string()
    .max(1024)
    .optional()
    .describe(
      'A folder path, name or ID; "none" for no folder, also where the upload profile names one'
    ),
  tags: z
    .array(z.string().min(1).max(200))
    .max(PROFILE_TAG_LIMIT)
    .optional()
    .describe(`Tag names or IDs, up to ${PROFILE_TAG_LIMIT}`),
  profile: z
    .string()
    .max(100)
    .optional()
    .describe(
      'An upload profile ID or name from get_account, or "none" to use no profile'
    ),
}
type OptionArgs = z.infer<z.ZodObject<typeof optionFields>>

const DEFAULTS_NOTE =
  'Options left out follow the account defaults and its upload profile.'

const sameText = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0

/**
 * Resolves `profile`, `folder` and `tags` for a token whose upload settings
 * are fixed, checking only against what the token fixes so unknown names
 * never enumerate the account's profiles, folders or tags.
 */
async function fixedResourceOptions(
  principal: AgentPrincipal,
  args: Pick<OptionArgs, 'profile' | 'folder' | 'tags'>
): Promise<Pick<UploadRequestOptions, 'profileId' | 'folderId' | 'tagIds'>> {
  const token = principal.user.apiToken!
  const userId = principal.user.id
  const bound = token.profileId
  const profileRefusal = bound
    ? 'This token is restricted to its upload profile.'
    : 'This token cannot override its upload settings.'
  const settingRefusal = bound
    ? 'This token cannot override its upload profile.'
    : 'This token cannot override its upload settings.'

  const result: Pick<
    UploadRequestOptions,
    'profileId' | 'folderId' | 'tagIds'
  > = {}

  let activeProfileId: string | null | undefined
  const getActiveProfileId = async () => {
    if (activeProfileId !== undefined) return activeProfileId
    if (bound) {
      activeProfileId = bound
      return activeProfileId
    }
    const account = await prisma.user.findUnique({
      where: { id: userId },
      select: { defaultUploadProfileId: true },
    })
    activeProfileId = account?.defaultUploadProfileId ?? null
    return activeProfileId
  }

  let activeProfile:
    { id: string; name: string; options: unknown } | null | undefined
  const getActiveProfile = async () => {
    if (activeProfile !== undefined) return activeProfile
    const id = await getActiveProfileId()
    activeProfile = id
      ? await prisma.uploadProfile.findFirst({
          where: { id, userId },
          select: { id: true, name: true, options: true },
        })
      : null
    return activeProfile
  }

  if (args.profile) {
    const wanted = args.profile.trim()
    const allowedId = await getActiveProfileId()
    if (isNone(wanted)) {
      if (allowedId !== null) throw new UploadError(profileRefusal, 403)
      result.profileId = null
    } else if (!allowedId) {
      throw new UploadError(profileRefusal, 403)
    } else if (wanted === allowedId) {
      result.profileId = allowedId
    } else {
      const profile = await getActiveProfile()
      if (
        !profile ||
        (profile.name !== wanted && !sameText(profile.name, wanted))
      )
        throw new UploadError(profileRefusal, 403)
      result.profileId = allowedId
    }
  }

  if (args.folder || args.tags?.length) {
    const profile = await getActiveProfile()
    const profileOptions = profile
      ? uploadProfileOptionsSchema.parse(profile.options)
      : {}
    const saved = {
      ...definedEntries(profileOptions),
      ...definedEntries(tokenUploadOptions(token) ?? {}),
    }

    if (args.folder) {
      const named = saved.folderId
      const pinned =
        named && allows(principal.user, 'fileIntoFolder')
          ? ((
              await prisma.vaultFolder.findFirst({
                where: { id: named, userId },
                select: { id: true },
              })
            )?.id ?? null)
          : null
      if (pinned) {
        if (isNone(args.folder)) throw new UploadError(settingRefusal, 403)
        if (args.folder.trim() === pinned) {
          result.folderId = pinned
        } else {
          let picked: { id: string } | null = null
          try {
            picked = pickFolder(await accountFolders(userId), args.folder)
          } catch {
            throw new UploadError(settingRefusal, 403)
          }
          if (picked.id !== pinned) throw new UploadError(settingRefusal, 403)
          result.folderId = pinned
        }
      } else {
        result.folderId = (await namedFolder(userId, args.folder))?.id ?? null
      }
    }

    if (args.tags?.length) {
      const pinnedTagIds = saved.tagIds ?? []
      if (!pinnedTagIds.length) throw new UploadError(settingRefusal, 403)
      const pinnedSet = new Set(pinnedTagIds)
      const pinnedTags = (await listTags(userId)).filter((tag) =>
        pinnedSet.has(tag.id)
      )
      const chosen = new Set<string>()
      for (const value of args.tags) {
        const wanted = value.trim()
        const match =
          pinnedTags.find((tag) => tag.id === wanted) ??
          pinnedTags.find((tag) => sameText(tag.name, wanted))
        if (!match) throw new UploadError(settingRefusal, 403)
        chosen.add(match.id)
      }
      if (chosen.size !== pinnedSet.size)
        throw new UploadError(settingRefusal, 403)
      result.tagIds = [...chosen]
    }
  }

  return result
}

/**
 * The REST upload options a tool's arguments ask for. An option the caller
 * left out stays unset, so the account's defaults and the profile apply to it
 * exactly as they do over REST.
 */
async function uploadOptions(
  principal: AgentPrincipal,
  args: OptionArgs
): Promise<UploadRequestOptions> {
  if (args.expires_at && args.expires_in)
    throw new ToolError('Give `expires_at` or `expires_in`, not both.')
  // The upload code checks the same form; its answer does not say what it wants.
  if (
    args.expires_at &&
    !isoDateTimeWithOffset.safeParse(args.expires_at).success
  )
    throw new ToolError(
      '`expires_at` must be an ISO 8601 time with an offset, such as 2026-12-01T09:00:00Z.'
    )
  const userId = principal.user.id
  const options: UploadRequestOptions = {}
  if (args.visibility) options.visibility = VISIBILITY[args.visibility]
  if (args.password) options.password = args.password
  if (args.expires_at) options.expiresAt = args.expires_at
  if (args.expires_in) options.expiration = EXPIRY[args.expires_in]
  if (args.expiry_action)
    options.expiryAction = EXPIRY_ACTION[args.expiry_action]
  if (
    tokenFixesUploads(principal.user.apiToken) &&
    (args.profile || args.folder || args.tags?.length)
  ) {
    Object.assign(options, await fixedResourceOptions(principal, args))
    return options
  }
  // An upload profile can name a folder, so "none" asks for no folder.
  if (args.folder)
    options.folderId = (await namedFolder(userId, args.folder))?.id ?? null
  if (args.tags?.length)
    options.tagIds = [
      ...new Set((await pickTags(userId, args.tags)).map((tag) => tag.id)),
    ]
  if (args.profile) options.profileId = await pickProfile(userId, args.profile)
  return options
}

/** The name a new file gets: its last path component, without control characters. */
function cleanName(value: string): string {
  const name = uploadDisplayName(value.trim())
  if (!name)
    throw new ToolError('`filename` must be a file name, such as notes.txt.')
  return name
}

/**
 * The type inline bytes are stored under when the caller names none.
 * Publication refuses a type the bytes contradict, so what the bytes are
 * recognized as wins. Text stays `text/plain` unless it is recognized as
 * another text format, such as XML: a few binary formats are recognized by
 * two or three letters, and prose must not become a broken image.
 */
async function inlineType(bytes: Uint8Array, isText: boolean): Promise<string> {
  const detected = (
    await fileTypeFromBuffer(bytes.subarray(0, TYPE_CHECK_BYTES))
  )?.mime
  if (!isText) return detected ?? 'application/octet-stream'
  return detected &&
    (detected.startsWith('text/') || detected === 'application/xml')
    ? detected
    : 'text/plain'
}

const tooLarge = (field: string, bytes: number, limit: number) =>
  new ToolError(
    `\`${field}\` is ${bytes} bytes; this tool takes up to ${limit} (${formatBytes(limit)}). For anything larger, call create_upload_url and run the curl command it returns.`
  )

function utf8(field: string, text: string): Buffer {
  const bytes = Buffer.from(text, 'utf8')
  if (bytes.length > MAX_TEXT_BYTES)
    throw tooLarge(field, bytes.length, MAX_TEXT_BYTES)
  return bytes
}

function decodeBase64(value: string): Buffer {
  const packed = value.replace(/\s+/g, '')
  // Padding is cut by hand: a pattern for "ends in =" tries every run of `=`
  // in a long value, and the time that takes grows with its square.
  let end = packed.length
  while (end > 0 && packed[end - 1] === '=') end--
  const data = packed.slice(0, end)
  // Checked before decoding, which would silently skip what is not base64.
  if (!/^[A-Za-z0-9+/]*$/.test(data) || data.length % 4 === 1)
    throw new ToolError(
      '`base64` is not valid base64. Send standard base64, or call create_upload_url to upload the file from disk.'
    )
  // Four characters carry three bytes.
  const size = Math.floor((data.length * 3) / 4)
  if (size > MAX_BASE64_BYTES) throw tooLarge('base64', size, MAX_BASE64_BYTES)
  return Buffer.from(data, 'base64')
}

/** The address of the request built here; it is never fetched. */
const INTERNAL_UPLOAD_URL = 'http://flare.internal/api/files'

/**
 * Publishes bytes held in memory through the upload path every client uses,
 * as one multipart request that never leaves the process.
 */
async function publishInline(
  { principal, request }: ToolContext,
  upload: {
    /** The tool that publishes, whose scopes the credential must still hold. */
    tool: ToolName
    bytes: Buffer
    name: string
    type: string
    options: UploadRequestOptions
    isPaste?: boolean
  }
): Promise<{ structured: z.infer<typeof newFileSchema> }> {
  try {
    await uploadLimiter.consume(principal.credentialKey)
  } catch {
    throw new ToolError(
      `Too many uploads: this connection may make ${uploadLimiter.points} a minute. Wait a minute, then continue.`,
      'denied'
    )
  }
  const form = new FormData()
  form.set(
    'file',
    new File([new Uint8Array(upload.bytes)], upload.name, { type: upload.type })
  )
  // Sent as bytes, not as the form's stream: an upload refused part way stops
  // reading, and an abandoned form stream rejects with nobody listening.
  const encoded = new Response(form)
  const file = await directUpload(
    new Request(INTERNAL_UPLOAD_URL, {
      method: 'POST',
      headers: { 'Content-Type': encoded.headers.get('content-type')! },
      body: await encoded.arrayBuffer(),
      signal: request.signal,
    }),
    principal.user,
    // The part's name is escaped in transit; the file gets this one as given.
    {
      options: upload.options,
      filename: upload.name,
      isPaste: upload.isPaste,
      // Asked in the transaction that publishes, once the upload holds a
      // named token's row (see `credentialHolds`).
      async authorize(tx) {
        const { scopes } = TOOL_CATALOG[upload.tool]
        if (!(await credentialHolds(tx, principal, scopes)))
          throw new ToolError(
            'This connection was disconnected or lost upload access, or the MCP server was turned off, while the file was being uploaded. Nothing was published.',
            'denied'
          )
      },
    }
  )
  return {
    structured: {
      file: {
        id: file.id,
        name: file.name,
        type: file.type,
        size_bytes: file.size,
        url: file.pageUrl,
        raw_url: file.rawUrl,
        download_url: file.downloadUrl,
      },
    },
  }
}

const uploadFile = defineTool({
  name: 'upload_file',
  description: `Upload a small file whose contents are in this conversation: \`text\` up to ${formatBytes(MAX_TEXT_BYTES)}, or \`base64\` up to ${formatBytes(MAX_BASE64_BYTES)} for binary data. Returns the new file's ID and links. ${DEFAULTS_NOTE} For a file on disk, or anything larger, call create_upload_url instead, so the bytes do not pass through this conversation.`,
  input: z.strictObject({
    filename,
    text: z.string().optional().describe('The contents as UTF-8 text'),
    base64: z
      .string()
      .optional()
      .describe('The contents as base64, in place of `text`'),
    mime_type: mimeType
      .optional()
      .describe(
        'Such as image/svg+xml or text/html. Without it, binary data is stored as what it is recognized as and text as text/plain'
      ),
    ...optionFields,
  }),
  output: newFileSchema,
  async run(args, context) {
    const text = args.text || undefined
    const base64 = args.base64 || undefined
    if (text && base64)
      throw new ToolError(
        'Give the contents as `text` or as `base64`, not both.'
      )
    if (!text && !base64)
      throw new ToolError(
        'Give the contents as `text`, or as `base64` for binary data.'
      )
    const name = cleanName(args.filename)
    const bytes = text ? utf8('text', text) : decodeBase64(base64!)
    return publishInline(context, {
      tool: 'upload_file',
      bytes,
      name,
      type:
        args.mime_type?.toLowerCase() ??
        (await inlineType(bytes, Boolean(text))),
      options: await uploadOptions(context.principal, args),
    })
  },
})

const createPaste = defineTool({
  name: 'create_paste',
  description: `Share text or code as a paste, up to ${formatBytes(MAX_TEXT_BYTES)}. The extension of \`filename\` picks the syntax highlighting, such as snippet.py. Returns the paste's ID and links. ${DEFAULTS_NOTE}`,
  input: z.strictObject({
    content: z.string().min(1).describe('The text or code to share'),
    filename: filename.optional().describe('Default paste.txt'),
    ...optionFields,
  }),
  output: newFileSchema,
  async run(args, context) {
    if (!args.content.trim())
      throw new ToolError('`content` is empty. Give the text or code to share.')
    const bytes = utf8('content', args.content)
    return publishInline(context, {
      tool: 'create_paste',
      bytes,
      // What the paste page calls a paste nobody named.
      name: args.filename ? cleanName(args.filename) : 'paste.txt',
      type: await inlineType(bytes, true),
      options: await uploadOptions(context.principal, args),
      isPaste: true,
    })
  },
})

const createUploadUrlTool = defineTool({
  name: 'create_upload_url',
  description: `Get a one-time URL that uploads a file from disk, of any size the account allows, without its bytes passing through this conversation. The options are fixed now and the upload cannot change them. ${DEFAULTS_NOTE} Replace /path/to/file in a returned command with the file's path and run it: \`curl\` for a file up to ${formatBytes(PART_BYTES)}, \`parts_command\` for anything larger, which sends it in parts so a proxy's limit does not stop it. The URL takes one upload, which has to start within ${UPLOAD_MINUTES} minutes. The command prints JSON with the new file's ID and links. A failed \`curl\` can be run again until the URL expires, and a stopped \`parts_command\` continues where it was for ${UPLOAD_HOLD_HOURS} hours, so run it in the background when it may outlast your time limit for commands. Flare works out the file's type from its bytes; pass \`mime_type\` only to state it yourself.`,
  input: z.strictObject({
    filename: filename
      .optional()
      .describe('The name the file gets, in place of its name on disk'),
    mime_type: mimeType
      .optional()
      .describe('The type of the file, such as video/mp4 or application/zip'),
    ...optionFields,
  }),
  output: z.object({
    upload_url: z.string(),
    expires_at: z.string().describe('When the URL stops taking an upload'),
    max_file_bytes: z
      .number()
      .optional()
      .describe(
        'The largest file this upload takes: the instance limit, or what the storage quota has left; absent when neither limit applies'
      ),
    curl: z
      .string()
      .describe(
        `For a file up to ${formatBytes(PART_BYTES)}: run once, with /path/to/file replaced by the file to upload`
      ),
    parts_command: z
      .string()
      .describe(
        `For a larger file: run in a POSIX shell, with /path/to/file replaced`
      ),
  }),
  async run(args, { principal, origin }) {
    const name = args.filename ? cleanName(args.filename) : undefined
    const requested = await uploadOptions(principal, args)
    // Refused now, not when the file arrives: a folder, tag or profile that is
    // not the account's, a password the policy rejects, an expiry in the past.
    const resolved = await resolveUploadOptions(principal.user, requested)
    if (resolved.folderId && !allows(principal.user, 'fileIntoFolder'))
      throw new ToolError(
        'Your role cannot organize uploads into folders.',
        'denied'
      )
    if (resolved.tagIds.length && !hasPermission(principal.user, 'tags.manage'))
      throw new ToolError('Your role cannot apply tags.', 'denied')
    if (
      resolved.expiresAt &&
      !allows(principal.user, EXPIRY_EFFECTS[resolved.expiryAction])
    )
      throw new ToolError(
        'Your role does not allow the selected expiration action. Disable expiration or ask for the required permission.',
        'denied'
      )
    // What the URL fixes is everything the upload will use, the account's
    // defaults and its profile's settings included, as they stand now. A
    // profile made public a minute later cannot publish a file this URL was
    // meant to keep private. A token whose upload settings are fixed, by the
    // profile it is bound to or by settings of its own, is the exception: its
    // uploads always follow those settings as they are when they happen, and
    // it may not state them itself.
    const fixed: typeof requested = tokenFixesUploads(principal.user.apiToken)
      ? requested
      : {
          ...requested,
          visibility: resolved.visibility,
          expiration: resolved.expiration,
          expiryAction: resolved.expiryAction,
          randomizeFileUrls: resolved.randomizeFileUrls,
          shareStyle: resolved.shareStyle,
          tagIds: resolved.tagIds,
          profileId: resolved.profileId,
          folderId: resolved.folderId ?? null,
          // A time the caller stated is already in `requested`. A length of
          // time, such as a week, stays a length, so it is counted from the
          // upload and not from the making of this URL.
        }
    const capacity = uploadCapacity(
      await getConfig(),
      principal.user,
      principal.user.storageUsed
    )
    if (capacity.quotaBytes <= 0)
      throw new ToolError(
        'The storage quota of this account is used up, so nothing can be uploaded. Delete files to make room, or ask an administrator for more.'
      )
    // Only the hash the file will carry is kept; the password is not.
    const { password, ...options } = fixed
    const passwordHash = await hashFilePassword(password)
    const { url, expires_at } = await createUploadUrl(
      principal,
      origin,
      compact({
        filename: name,
        mimeType: args.mime_type?.toLowerCase(),
        options,
        passwordHash: passwordHash ?? undefined,
      })
    )
    const type = args.mime_type ? `;type=${args.mime_type.toLowerCase()}` : ''
    const maxBytes = Math.min(capacity.fileBytes, capacity.quotaBytes)
    return {
      structured: compact({
        upload_url: url,
        expires_at,
        max_file_bytes: Number.isFinite(maxBytes)
          ? Math.floor(maxBytes)
          : undefined,
        curl: `curl -sS -F "file=@/path/to/file${type}" "${url}"`,
        parts_command: partsCommand(url),
      }),
    }
  },
})

export const uploadsTools = [uploadFile, createPaste, createUploadUrlTool]
