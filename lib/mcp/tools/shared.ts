import type { Prisma } from '@prisma/client'
import * as z from 'zod'

import { setAuditTarget } from '@/lib/audit'
import { prisma } from '@/lib/database/prisma'
import { type FileAccessInfo, checkFileAccess } from '@/lib/files/access'
import { findFile } from '@/lib/files/delivery'
import type { fileListItem } from '@/lib/files/gallery-navigation'
import { fileUrls } from '@/lib/files/urls'
import { listFolders } from '@/lib/folders/service'
import { UNFILED, UNTAGGED } from '@/lib/library/contract'
import { listTags } from '@/lib/tags/manage'
import { mbToBytes } from '@/lib/utils/size'

import type { AgentPrincipal } from '../auth'
import type { ToolName } from '../catalog'
import { type AccountSummary, resolveAccount } from '../moderation'
import { compact, snakeCase } from '../results'
import { type ToolContext, ToolError } from '../tool'

/** The word tools take in place of a folder or tag to mean "has none". */
const NONE = 'none'
export const isNone = (value: string) => value.trim().toLowerCase() === NONE

export const visibility = z.enum(['public', 'private'])
export const VISIBILITY = { public: 'PUBLIC', private: 'PRIVATE' } as const
/** The tools' word for a stored visibility. */
export const visibilityOf = (file: { visibility: string }) =>
  file.visibility === 'PRIVATE' ? ('private' as const) : ('public' as const)

/** An account as other rows mention it. */
export const person = z.object({ id: z.string(), name: z.string().optional() })

/** A file as lists and single lookups answer it. */
export const fileRowSchema = z.object({
  id: z.string(),
  name: z.string(),
  type: z.string().describe('MIME type'),
  size_bytes: z.number(),
  uploaded_at: z.string(),
  visibility,
  has_password: z.boolean().optional(),
  url: z
    .string()
    .describe('The share page; private files need the owner signed in'),
  folder: z.string().optional().describe('Folder path, such as Work/Reports'),
  tags: z.array(z.string()).optional(),
  // A moderator's listing has no counts, as the REST moderation route has none.
  views: z.number().optional(),
  downloads: z.number().optional(),
  expires_at: z.string().optional(),
  expiry_action: z.enum(['delete', 'make_private']).optional(),
})
export type FileRow = z.infer<typeof fileRowSchema>

type ListedFile = ReturnType<typeof fileListItem>

/** Recorded sizes are megabytes; agents get whole bytes. */
export const sizeBytes = (megabytes: number) => Math.round(mbToBytes(megabytes))

/**
 * What a moderator sees of another account's file: the owner's folders, tags,
 * counts and expiry stay the owner's.
 */
export const sharedFileRow = (
  file: Pick<
    ListedFile,
    | 'id'
    | 'name'
    | 'mimeType'
    | 'size'
    | 'uploadedAt'
    | 'visibility'
    | 'hasPassword'
    | 'urlPath'
  >,
  origin: string
) =>
  compact({
    id: file.id,
    name: file.name,
    type: file.mimeType,
    size_bytes: sizeBytes(file.size),
    uploaded_at: file.uploadedAt.toISOString(),
    visibility: visibilityOf(file),
    has_password: file.hasPassword || undefined,
    url: fileUrls(file, { origin }).page,
  })

export function fileRow(
  file: ListedFile,
  origin: string,
  folders: ReadonlyMap<string, string>
): FileRow {
  return compact({
    ...sharedFileRow(file, origin),
    folder: file.folderId ? folders.get(file.folderId) : undefined,
    tags: file.tags.length ? file.tags.map((tag) => tag.name) : undefined,
    views: file.views,
    downloads: file.downloads,
    expires_at: file.expiresAt?.toISOString(),
    expiry_action: file.expiryAction
      ? file.expiryAction === 'DELETE'
        ? 'delete'
        : 'make_private'
      : undefined,
  }) as FileRow
}

export type FolderEntry = Awaited<ReturnType<typeof listFolders>>[number] & {
  /** The names from the top folder down, joined by `/`. */
  path: string
}

/** The account's folders, each with its full path. */
export async function accountFolders(userId: string): Promise<FolderEntry[]> {
  const folders = await listFolders(userId)
  const byId = new Map(folders.map((folder) => [folder.id, folder]))
  const paths = new Map<string, string>()
  const pathOf = (startId: string): string => {
    const cached = paths.get(startId)
    if (cached !== undefined) return cached
    const chain: (typeof folders)[number][] = []
    const seen = new Set<string>()
    let currentId: string | null = startId
    let base = ''
    while (currentId) {
      const hit = paths.get(currentId)
      if (hit !== undefined) {
        base = hit
        break
      }
      if (seen.has(currentId)) break
      const folder = byId.get(currentId)
      if (!folder) break
      seen.add(currentId)
      chain.push(folder)
      currentId = folder.parentId
    }
    // A cycle cannot be saved, but a path must never loop on one or cache
    // cycle-dependent prefixes for unrelated entries.
    const cyclic = Boolean(currentId && seen.has(currentId))
    let built = base
    for (let i = chain.length - 1; i >= 0; i--) {
      built = built ? `${built}/${chain[i].name}` : chain[i].name
      if (!cyclic) paths.set(chain[i].id, built)
    }
    return built
  }
  return folders
    .map((folder) => ({ ...folder, path: pathOf(folder.id) }))
    .sort((a, b) => a.path.localeCompare(b.path))
}

export const folderPathMap = (folders: readonly FolderEntry[]) =>
  new Map(folders.map((folder) => [folder.id, folder.path]))

const sameText = (a: string, b: string) =>
  a.localeCompare(b, undefined, { sensitivity: 'accent' }) === 0

/**
 * The item an argument names: its ID, or its name in any letter case when
 * only one item has it. `tool` lists the items.
 */
export function pickNamed<
  Item extends { id: string; name: string; path?: string },
>(kind: string, tool: ToolName, items: readonly Item[], value: string): Item {
  const wanted = value.trim()
  const byId = items.find((item) => item.id === wanted)
  if (byId) return byId
  const named = items.filter((item) => sameText(item.name, wanted))
  if (named.length === 1) return named[0]
  throw new ToolError(
    named.length
      ? `Several ${kind}s are called "${value}": ${named
          .map(({ id, name, path }) => path ?? `${name} (${id})`)
          .join(
            ', '
          )}. Use the ${named[0].path === undefined ? '' : 'full path or the '}${kind} ID.`
      : `No ${kind} matches "${value}". Call ${tool} to see the ${kind}s.`
  )
}

/** The folder an argument names: its ID, its full path, or its name. */
export function pickFolder(
  folders: readonly FolderEntry[],
  value: string
): FolderEntry {
  const path = value.trim().replace(/^\/+|\/+$/g, '')
  return (
    folders.find((folder) => folder.id === path) ??
    folders.find((folder) => sameText(folder.path, path)) ??
    pickNamed('folder', 'list_folders', folders, path)
  )
}

/** The folder an argument names; null for "none" and for no argument. */
export async function namedFolder(
  userId: string,
  value: string | null | undefined
) {
  return value && !isNone(value)
    ? pickFolder(await accountFolders(userId), value)
    : null
}

/** The `folder` filter value `GET /api/files` takes for a tool's `folder` argument. */
export async function folderFilter(userId: string, value: string) {
  return (await namedFolder(userId, value))?.id ?? UNFILED
}

/** The tag an argument names, by ID or by name. */
export async function pickTag(userId: string, value: string) {
  return (await pickTags(userId, [value]))[0]
}

/** The tags several arguments name, read from the account once. */
export async function pickTags(userId: string, values: readonly string[]) {
  if (!values.length) return []
  const tags = await listTags(userId)
  return values.map((value) => pickNamed('tag', 'list_tags', tags, value))
}

export async function tagFilter(userId: string, value: string) {
  if (isNone(value)) return UNTAGGED
  return (await pickTag(userId, value)).id
}

/** How tools describe the `file` argument they share. */
export const fileReference = z
  .string()
  .min(1)
  .max(2048)
  .describe(
    'A file ID from search_files, its share URL, or its /user/name path'
  )

/**
 * The file of `accountId` an argument names: an ID, a share URL, or a
 * `/user/name` path. Anyone else's file answers exactly like a missing one,
 * with `missing`. `select` must include `userId`.
 */
async function accountFile<S extends Prisma.FileSelect & { userId: true }>(
  accountId: string,
  reference: string,
  select: S,
  missing: string
): Promise<Prisma.FileGetPayload<{ select: S }>> {
  const value = reference.trim()
  if (value.includes('\0')) throw new ToolError(missing)
  let path: string | null = null
  if (/^https?:\/\//i.test(value)) path = URL.parse(value)?.pathname ?? null
  else if (value.startsWith('/')) path = value
  let file: Prisma.FileGetPayload<{ select: S }> | null = null
  if (path !== null) {
    const [userUrlId, ...rest] = path.split('/').filter(Boolean)
    if (userUrlId && rest.length) {
      let filename = rest[0]
      try {
        filename = decodeURIComponent(rest[0])
      } catch {
        // A name that is not valid percent-encoding is looked up as written.
      }
      if (userUrlId.includes('\0') || filename.includes('\0'))
        throw new ToolError(missing)
      file = await findFile({ userUrlId, filename }, select)
    }
  } else file = await findFile({ id: value }, select)
  if (!file || (file as { userId: string }).userId !== accountId)
    throw new ToolError(missing)
  return file
}

/** The account's own file an argument names, found as `accountFile` finds it. */
export function ownFile<S extends Prisma.FileSelect & { userId: true }>(
  principal: AgentPrincipal,
  reference: string,
  select: S
): Promise<Prisma.FileGetPayload<{ select: S }>> {
  return accountFile(
    principal.user.id,
    reference,
    select,
    `No file of this account matches "${reference}". Use search_files to find it.`
  )
}

/** The files of `userId` a batch tool names, by ID. Missing and foreign IDs are reported together. */
export async function filesById<
  Extra extends Prisma.FileSelect = Record<never, never>,
>(
  userId: string,
  ids: readonly string[],
  extra?: Extra
): Promise<{
  unique: string[]
  found: Map<
    string,
    { id: string; name: string } & Prisma.FileGetPayload<{ select: Extra }>
  >
}> {
  const unique = [...new Set(ids)]
  const safe = unique.filter((id) => !id.includes('\0'))
  const select: Prisma.FileSelect = extra
    ? { id: true, name: true, ...extra }
    : { id: true, name: true }
  const files = safe.length
    ? ((await prisma.file.findMany({
        where: { id: { in: safe }, userId },
        select,
      })) as unknown as ({ id: string; name: string } & Prisma.FileGetPayload<{
        select: Extra
      }>)[])
    : []
  const found = new Map(files.map((file) => [file.id, file]))
  return { unique, found }
}

/** The account a call in moderator mode acts on, or null in owner mode. */
export async function moderatedAccount({
  moderating,
}: Pick<ToolContext, 'moderating'>): Promise<AccountSummary | null> {
  return moderating === null ? null : resolveAccount(moderating)
}

/** What a tool says about a file of the moderated account that is not there. */
export const NOT_THEIRS =
  'No file of that account matches. Use search_files with the same `account` to find it.'

/**
 * A file of the account a moderator names, found as `accountFile` finds it,
 * and only if the app's delivery rules let this moderator open it
 * (`checkFileAccess`, which lets `content.read` past visibility and
 * passwords). Any other file answers exactly like a missing one.
 */
export async function moderatedFile<
  S extends Prisma.FileSelect & { userId: true },
>(
  principal: AgentPrincipal,
  accountId: string,
  reference: string,
  select: S
): Promise<Prisma.FileGetPayload<{ select: S }>> {
  const file = await accountFile(
    accountId,
    reference,
    {
      ...select,
      id: true,
      visibility: true,
      password: true,
      uploadOptions: true,
    },
    NOT_THEIRS
  )
  const access = await checkFileAccess(file as unknown as FileAccessInfo, {
    user: { id: principal.user.id, permissions: principal.user.permissions },
  })
  if (!access.allowed || !access.canModerate) throw new ToolError(NOT_THEIRS)
  return file as unknown as Prisma.FileGetPayload<{ select: S }>
}

/** The audit event of a moderator's call names the account it looked at. */
export function auditAccount(account: AccountSummary) {
  setAuditTarget({
    type: 'user',
    id: account.id,
    name: account.name ?? undefined,
  })
}

/** Up to 50 file IDs, the size every batch tool accepts. */
export const fileIds = z
  .array(z.string().min(1).max(128))
  .min(1)
  .max(50)
  .describe('File IDs from search_files, 1 to 50')

/**
 * The account's upload profile an argument names. Two names may differ only
 * by letter case, so after the ID an exact one goes first.
 */
export async function ownProfile(userId: string, value: string) {
  const wanted = value.trim()
  const profiles = await prisma.uploadProfile.findMany({
    where: { userId },
    orderBy: { name: 'asc' },
  })
  return (
    profiles.find((profile) => profile.id === wanted) ??
    profiles.find((profile) => profile.name === wanted) ??
    pickNamed('upload profile', 'get_account', profiles, value)
  )
}

/** The ID of the upload profile an argument names, as `ownProfile` finds it; null for "none". */
export async function pickProfile(
  userId: string,
  value: string
): Promise<string | null> {
  return isNone(value) ? null : (await ownProfile(userId, value)).id
}

/** Text ended as a sentence; some services' refusals are not written as one. */
export const sentence = (text: string) =>
  /[.!?]$/.test(text) ? text : `${text}.`

/**
 * A value read by the schema a service or its route reads it with, so a tool
 * refuses exactly what the route refuses, in the route's words. A refusal
 * names the argument: the field in snake case, unless `names` has another.
 */
export function serviceInput<Schema extends z.ZodType>(
  schema: Schema,
  value: unknown,
  names: Record<string, string> = {}
): z.infer<Schema> {
  const parsed = schema.safeParse(value)
  if (parsed.success) return parsed.data
  const [issue] = parsed.error.issues
  const field = issue.path[0]
  const name =
    field === undefined
      ? undefined
      : (names[String(field)] ?? snakeCase(String(field)))
  throw new ToolError(name ? `\`${name}\`: ${issue.message}` : issue.message)
}

/** A new file as the tools that make one answer it. */
export const newFileSchema = z.object({
  file: z.object({
    id: z.string(),
    name: z.string(),
    type: z.string().describe('MIME type'),
    size_bytes: z.number(),
    url: z
      .string()
      .describe('The share page; private files need the owner signed in'),
    raw_url: z.string().describe('The bytes, shown in the browser'),
    download_url: z.string().describe('The bytes, as a download'),
  }),
})
