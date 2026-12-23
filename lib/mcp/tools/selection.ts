import type { Prisma } from '@prisma/client'
import * as z from 'zod'

import { prisma } from '@/lib/database/prisma'
import { accountFileTypes } from '@/lib/files/list'
import {
  type AgentFileFilters,
  fileListFilters,
} from '@/lib/files/list-filters'
import type { AccountFileFilters } from '@/lib/files/manage'
import { visualMatchIds } from '@/lib/search/visual/search'
import { isoDateTimeWithOffset } from '@/lib/utils/iso-datetime'

import type { ToolName } from '../catalog'
import { ToolError } from '../tool'
import {
  fileIds,
  folderFilter,
  folderRoot,
  foldersBelow,
  pickTag,
  tagFilter,
} from './shared'

/** Type families the tools take besides an exact MIME type. */
export const FAMILIES = [
  'image',
  'video',
  'audio',
  'text',
  'application',
] as const

const isoMoment = z
  .string()
  .max(40)
  .describe(
    'A date (2026-11-21), which means 00:00 UTC, or an ISO 8601 time with offset'
  )

/**
 * The moment a tool's argument names. A date by itself is its start in UTC.
 * The database keeps years of four digits.
 */
function moment(name: string, value: string): Date {
  const at = new Date(value)
  const year = at.getUTCFullYear()
  if (
    (!z.iso.date().safeParse(value).success &&
      !isoDateTimeWithOffset.safeParse(value).success) ||
    !(year >= 1000 && year <= 9999)
  )
    throw new ToolError(
      `\`${name}\` must be a date, such as 2026-11-21, or an ISO 8601 time with an offset.`
    )
  return at
}

/** A type as a list request keeps it: `image/` for a family, or the exact type. */
function wantedType(value: string | undefined): string | undefined {
  const wanted = value?.trim().toLowerCase()
  const family = FAMILIES.find((name) => name === wanted?.replace(/\/$/, ''))
  return family ? `${family}/` : wanted
}

/** What narrows a list of the account's own files, the same in every tool. */
export const filterFields = {
  query: z.string().max(200).optional(),
  type: z
    .string()
    .max(120)
    .optional()
    .describe(
      'A family (image, video, audio, text, application) or an exact MIME type such as application/pdf'
    ),
  folder: z
    .string()
    .max(1024)
    .optional()
    .describe(
      'A folder path, name or ID, for the files directly in it; "none" for files in no folder'
    ),
  subfolders: z
    .boolean()
    .optional()
    .describe('With `folder`: also the files in every folder below it'),
  tag: z
    .string()
    .max(200)
    .optional()
    .describe('A tag name or ID; "none" for untagged files'),
  without_tag: z
    .string()
    .max(200)
    .optional()
    .describe('A tag name or ID; leaves out the files that have it'),
  visibility: z.enum(['public', 'private', 'password']).optional(),
  uploaded_after: isoMoment.optional(),
  uploaded_before: isoMoment.optional(),
  uploaded_by: z
    .enum(['agent', 'person'])
    .optional()
    .describe('Whether an AI agent uploaded the file, or its owner did'),
}
export type FileFilters = z.infer<z.ZodObject<typeof filterFields>>

/**
 * What filters mean, with folders and tags by ID, so it can be kept and read
 * again later (`readList`).
 */
export type ListRequest = {
  /** What the library itself narrows by, as its query string. */
  query: string
  /** What only tools can narrow by. */
  filters: Pick<AgentFileFilters, 'withoutTag' | 'byAgent'>
  /** An exact MIME type, or a family of them, ending in `/`. */
  type?: string
  /** A folder whose subfolders count as well. */
  root?: string
}

/**
 * The list request these filters mean. Names of folders and tags are looked
 * up here, so one that does not exist is refused rather than matching nothing.
 */
export async function listRequest(
  userId: string,
  args: FileFilters
): Promise<ListRequest> {
  const query = new URLSearchParams()
  if (args.query) query.set('search', args.query)
  if (args.uploaded_after)
    query.set(
      'dateFrom',
      moment('uploaded_after', args.uploaded_after).toISOString()
    )
  if (args.uploaded_before) {
    // `dateTo` is the last moment that counts; times have whole milliseconds.
    const end = moment('uploaded_before', args.uploaded_before).getTime() - 1
    query.set('dateTo', new Date(end).toISOString())
  }
  if (args.visibility)
    query.set(
      'visibility',
      args.visibility === 'password' ? 'hasPassword' : args.visibility
    )
  if (args.subfolders && !args.folder)
    throw new ToolError(
      '`subfolders` needs `folder`, the one whose subfolders to include.'
    )
  if (args.folder && !args.subfolders)
    query.set('folder', await folderFilter(userId, args.folder))
  if (args.tag) query.set('tag', await tagFilter(userId, args.tag))
  const root =
    args.folder && args.subfolders
      ? await folderRoot(userId, args.folder)
      : undefined
  const type = wantedType(args.type)
  return {
    filters: {
      ...(args.without_tag && {
        withoutTag: (await pickTag(userId, args.without_tag)).id,
      }),
      ...(args.uploaded_by && { byAgent: args.uploaded_by === 'agent' }),
    },
    ...(type && { type }),
    ...(root && { root }),
    query: query.toString(),
  }
}

/**
 * A list request as the library reads it, with the types and subfolders the
 * account has now; null when no file can match.
 */
export async function readList(
  userId: string,
  { query, filters, type, root }: ListRequest
): Promise<{ query: URLSearchParams; filters: AgentFileFilters } | null> {
  const params = new URLSearchParams(query)
  if (type) {
    const types = (await accountFileTypes(userId)).filter((held) =>
      type.endsWith('/')
        ? held.toLowerCase().startsWith(type)
        : held.toLowerCase() === type
    )
    if (!types.length) return null
    params.set('types', types.join(','))
  }
  return {
    query: params,
    filters: {
      ...filters,
      ...(root && { folders: await foldersBelow(userId, root) }),
    },
  }
}

/**
 * The files of a list request as conditions for a query of one's own; null
 * when none can match. `seen` is what visual search found for its words.
 */
export async function listConditions(
  userId: string,
  request: ListRequest,
  seen?: readonly string[]
) {
  const list = await readList(userId, request)
  if (!list) return null
  const visual =
    seen ?? (await visualMatchIds(userId, list.query.get('search')))
  return fileListFilters(userId, list.query, visual, list.filters)
}

/** The files some filters match, as such conditions. */
export const fileConditions = async (userId: string, args: FileFilters) =>
  listConditions(userId, await listRequest(userId, args))

const NO_FILE: Prisma.FileWhereInput = { id: { in: [] } }

/**
 * What a moderator's listing of another account can narrow by: name and image
 * text, type and stored visibility, as the REST moderation route does. The
 * owner's own list also filters by folder, tag and date and sorts, and those
 * are refused here, not dropped, so no answer looks narrower than it is.
 */
export function accountListing(
  args: FileFilters & { sort?: string },
  tool: ToolName
): AccountFileFilters {
  const unsupported = (
    [
      'folder',
      'subfolders',
      'tag',
      'without_tag',
      'uploaded_after',
      'uploaded_before',
      'uploaded_by',
      'sort',
    ] as const
  ).filter((name) => args[name] !== undefined)
  if (unsupported.length)
    throw new ToolError(
      `With \`account\`, ${tool} finds files only by \`query\`, \`type\` and \`visibility\` (public or private); leave out ${unsupported
        .map((name) => `\`${name}\``)
        .join(', ')}.`
    )
  if (args.visibility === 'password')
    throw new ToolError(
      'With `account`, `visibility` is "public" or "private". Each file says whether it has a password.'
    )
  return {
    search: args.query ?? '',
    visibility: args.visibility ?? '',
    type: wantedType(args.type) ?? '',
  }
}

/** The most files one call changes when it names them by filters. */
export const MATCHING_LIMIT = 1000

/**
 * The files a batch tool acts on: by ID, or every file some filters match.
 * Filters come with the number of files the caller expects, so a call can
 * never reach more files than its caller has seen counted.
 */
export const selectionFields = {
  files: fileIds.optional(),
  matching: z
    .strictObject(filterFields)
    .optional()
    .describe(
      'In place of `files`: every file these filters match, as search_files takes them. Needs `expected_total`'
    ),
  expected_total: z
    .number()
    .int()
    .min(1)
    .max(MATCHING_LIMIT)
    .optional()
    .describe(
      `With \`matching\`: the \`total\` search_files answered for the same filters, up to ${MATCHING_LIMIT}. If it is no longer right, nothing is changed`
    ),
}
type Selection = z.infer<z.ZodObject<typeof selectionFields>>

/** The files a call names. */
export type Chosen = {
  ids: string[]
  /** For files named by filters: whether one matches them still. */
  matches?: (id: string) => Promise<boolean>
}

/** The account's own files a call names. */
export async function chosenFiles(
  userId: string,
  { files, matching, expected_total: expected }: Selection
): Promise<Chosen> {
  if (files && matching)
    throw new ToolError('Give `files` or `matching`, not both.')
  if (files) return { ids: [...new Set(files)] }
  if (!matching)
    throw new ToolError(
      'Say which files: `files` with their IDs, or `matching` with filters and `expected_total`.'
    )
  // A blank filter narrows nothing.
  if (
    !Object.values(matching).some((value) =>
      typeof value === 'string' ? value.trim() : value
    )
  )
    throw new ToolError(
      '`matching` names no filter, which would mean every file. Give at least one, such as `type`, `folder` or `uploaded_before`.'
    )
  if (expected === undefined)
    throw new ToolError(
      '`matching` needs `expected_total`: call search_files with the same filters, check what it finds, and give its `total`.'
    )
  const request = await listRequest(userId, matching)
  // The words are looked up once: what a picture shows does not change.
  const seen = await visualMatchIds(userId, matching.query ?? null)
  const conditions = async () =>
    (await listConditions(userId, request, seen))?.where ?? NO_FILE
  const where = await conditions()
  const found = await prisma.file.findMany({
    where,
    orderBy: [{ uploadedAt: 'asc' }, { id: 'asc' }],
    take: MATCHING_LIMIT + 1,
    select: { id: true },
  })
  if (found.length > MATCHING_LIMIT)
    throw new ToolError(
      `Nothing was changed: these filters match ${await prisma.file.count({ where })} files, and one call takes up to ${MATCHING_LIMIT}. Narrow them, for example with upload dates, and make several calls.`
    )
  if (found.length !== expected)
    throw new ToolError(
      `Nothing was changed: these filters match ${found.length} files, not ${expected}. Look again with search_files, then give the number it answers.`
    )
  return {
    ids: found.map(({ id }) => id),
    async matches(id) {
      // Which folders lie below one can change as well.
      const now = request.root ? await conditions() : where
      return (await prisma.file.count({ where: { AND: [now, { id }] } })) > 0
    },
  }
}
