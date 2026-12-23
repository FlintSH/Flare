import { ExpiryAction } from '@/types/events'
import * as z from 'zod'

import { setAuditOutcome, setAuditTarget } from '@/lib/audit'
import { prisma } from '@/lib/database/prisma'
import {
  cancelFileExpiration,
  scheduleFileExpiration,
} from '@/lib/files/expiry'
import {
  type FileAuthority,
  deleteFile,
  fileNameSchema,
  fileSettingsSchema,
  renameFile,
  updateFileSettings,
} from '@/lib/files/manage'
import { renameExtension } from '@/lib/files/name'
import { hashFilePassword } from '@/lib/files/password-hash'
import { FILE_PASSWORD_MIN_LENGTH } from '@/lib/files/password-policy'
import { fileUrls } from '@/lib/files/urls'
import { moveFilesToFolder } from '@/lib/folders/service'
import { HttpError } from '@/lib/http/errors'
import { loggers } from '@/lib/logger'
import { fileTagMembership } from '@/lib/tags/membership'
import { changeFileTags } from '@/lib/tags/service'

import { compact } from '../results'
import { type ToolContext, ToolError, defineTool } from '../tool'
import { folderChange } from './folders'
import {
  type Chosen,
  MATCHING_LIMIT,
  chosenFiles,
  selectionFields,
} from './selection'
import {
  NONE,
  accountFolders,
  fileReference,
  filesById,
  moderatedAccount,
  ownFile,
  ownFilesById,
  pickFolder,
  pickTags,
} from './shared'
import { tagChange } from './tags'

const logger = loggers.api

/** How a batch tool answers for one file. */
const fileResult = z.object({
  id: z.string(),
  name: z.string().optional(),
  ok: z.boolean(),
  error: z.string().optional().describe('Why this file was left as it was'),
})
type FileResult = z.infer<typeof fileResult>

type NamedFile = { id: string; name: string }

/**
 * How long one call keeps changing files. Clients and the proxies on the way
 * to them stop waiting for an answer after about a minute.
 */
const BATCH_TIME_MS = 45_000
/** How often it asks again whether the connection may still do this. */
const RECHECK_MS = 250
const NOT_REACHED = 'Not reached in time. Call again for this file.'
const NO_LONGER = 'It no longer matched the filters when its turn came.'
/** The failures an answer about files named by filters lists. */
const LISTED_FAILURES = 20

/** What a batch answers about files named by filters, in place of a row for each. */
const matchedSchema = z.object({
  ok: z
    .number()
    .describe('Files that are now as asked, whether or not they were before'),
  failed: z.number().optional().describe('Files left as they were'),
  failures: z
    .array(fileResult)
    .optional()
    .describe(`The first ${LISTED_FAILURES} of those, with the reasons`),
  not_reached: z
    .number()
    .optional()
    .describe(
      'Files this call had no time for. Count what is left with search_files, then call again'
    ),
})
type Matched = z.infer<typeof matchedSchema>

/** How the batch tools answer: `results` for files named by ID, `matched` for filters. */
const batchAnswer = <Row extends z.ZodType>(row: Row) => ({
  results: z.array(row).optional().describe('One row for each of `files`'),
  matched: matchedSchema.optional().describe('For `matching`'),
})

/** How every batch tool is told which files it is about. */
const SELECTING = `Name the files by ID, or give \`matching\` with filters to reach up to ${MATCHING_LIMIT} at once.`

const NOT_OWN =
  'No file of this account has this ID. Use search_files to find it.'
const NOT_THEIRS =
  'No file of that account has this ID. Use search_files with the same `account` to find it.'

/**
 * Whose files a batch acts on, and under whose authority: the caller's own,
 * or, in moderator mode, the named account's as a moderator. A moderator
 * never acts as that account, and the services find only its files.
 */
async function batchAuthority(
  context: Pick<ToolContext, 'principal' | 'moderating' | 'requireModeration'>,
  { matching }: { matching?: object }
): Promise<{ userId: string; authority: FileAuthority; missing: string }> {
  const account = await moderatedAccount(context)
  // The filters read folders and tags, which stay the owner's to see.
  if (account && matching)
    throw new ToolError(
      'With `account`, name the files by ID in `files`; `matching` works only on your own.'
    )
  return account
    ? {
        userId: account.id,
        authority: { as: 'moderator', accountId: account.id },
        missing: NOT_THEIRS,
      }
    : {
        userId: context.principal.user.id,
        authority: { as: 'owner', userId: context.principal.user.id },
        missing: NOT_OWN,
      }
}

/** The audit event names the file a call is about, or says how many. */
function auditFiles(files: readonly NamedFile[]) {
  if (files.length === 1)
    setAuditTarget({ type: 'file', id: files[0].id, name: files[0].name })
  else if (files.length)
    setAuditTarget({ type: 'file', name: `${files.length} files` })
}

/** Why one file of a batch failed, worded for the agent. */
function failureText(error: unknown): string {
  if (error instanceof ToolError) return error.message
  // The services word these for the person calling them.
  if (error instanceof HttpError) {
    if (error.status >= 500)
      logger.error('A file in an MCP batch failed', error)
    return error.message
  }
  logger.error('A file in an MCP batch failed', error as Error)
  return 'Flare could not complete this for the file. Check it with get_file before trying again.'
}

/**
 * A batch in which no file succeeded is a failed call: the agent gets an
 * error and the audit log a failure, where a list of refusals would be
 * recorded as a success.
 */
function settled<Row extends FileResult>(
  results: Row[],
  nothing: string,
  outcome?: ToolError['outcome']
) {
  if (results.some((result) => result.ok)) return results
  const reasons = new Map<string, string[]>()
  for (const { id, error = '' } of results)
    reasons.set(error, [...(reasons.get(error) ?? []), id])
  throw new ToolError(
    `${nothing} ${[...reasons]
      .map(([error, ids]) => `${ids.join(', ')}: ${error}`)
      .join(' ')}`,
    outcome
  )
}

/** The rows of a batch that named its files by filters, as counts. */
function summed(
  results: readonly FileResult[],
  nothing: string,
  outcome: ToolError['outcome']
): Matched {
  // Nothing at all succeeded: a failed call, as for files named by ID.
  if (!results.some(({ ok }) => ok))
    settled(results.slice(0, LISTED_FAILURES), nothing, outcome)
  const late = results.filter(({ error }) => error === NOT_REACHED)
  const failed = results.filter(({ ok, error }) => !ok && error !== NOT_REACHED)
  return compact({
    ok: results.length - failed.length - late.length,
    failed: failed.length || undefined,
    failures: failed.length ? failed.slice(0, LISTED_FAILURES) : undefined,
    not_reached: late.length || undefined,
  })
}

/**
 * Runs `change` for each file a batch names, one after another because every
 * change locks the same account. A file that fails is reported and the rest
 * still run. IDs that are not files of the account acted on (the caller's,
 * or the moderated one's) never reach the service.
 *
 * A batch can run for the better part of a minute, so it asks again what a
 * call is otherwise asked once: a few times a second whether the connection
 * may still do this, which ends the batch when it may not, and before each
 * file named by filters whether it still matches them.
 */
async function eachFile<Extra extends object = object>(
  { principal, recheck }: Pick<ToolContext, 'principal' | 'recheck'>,
  { ids, matching }: Chosen,
  nothing: string,
  change: (file: NamedFile) => Promise<Extra | void>,
  { userId, missing } = { userId: principal.user.id, missing: NOT_OWN }
) {
  type Row = FileResult & Partial<Extra>
  const deadline = Date.now() + BATCH_TIME_MS
  const { unique, found } = await filesById(userId, ids)
  let asked = -Infinity
  const stillDue = async ({ id }: NamedFile) => {
    if (Date.now() - asked >= RECHECK_MS) {
      await prisma.$transaction((tx) => recheck(tx))
      asked = Date.now()
    }
    if (
      matching &&
      !(await prisma.file.count({ where: { AND: [matching, { id }] } }))
    )
      throw new ToolError(NO_LONGER)
  }
  const results: Row[] = []
  let ended: string | undefined
  for (const id of unique) {
    const file = found.get(id)
    const over = !file
      ? missing
      : (ended ?? (Date.now() > deadline ? NOT_REACHED : undefined))
    if (!file || over) {
      results.push({ id, ...file, ok: false, error: over } as Row)
      continue
    }
    try {
      // react-doctor-disable-next-line react-doctor/async-await-in-loop -- every change locks the same account, so they run one after another
      await stillDue(file)
      results.push({ ...file, ok: true, ...(await change(file)) } as Row)
    } catch (error) {
      const reason = failureText(error)
      if (error instanceof ToolError && error.outcome === 'denied')
        ended = reason
      results.push({ ...file, ok: false, error: reason } as Row)
    }
  }
  // Set after the changes, because the delete service names each file it
  // deletes as the target and a batch is not about its last file.
  auditFiles([...found.values()])
  const outcome = ended ? 'denied' : 'failure'
  const answer = matching
    ? { matched: summed(results, nothing, outcome) }
    : { results: settled(results, nothing, outcome) }
  if (ended) setAuditOutcome(outcome)
  return answer
}

const isNone = (value: string) => value.trim().toLowerCase() === NONE

const moveFiles = defineTool({
  name: 'move_files',
  description: `Move files into a folder, or out of folders with \`folder: "none"\`. ${SELECTING} If one ID is not a file of this account, no file moves. A file is in one folder at a time, so this replaces the folder it was in. Links and visibility do not change, but a public file directly in a folder that has a public link appears on that folder's page.`,
  input: z.strictObject({
    ...selectionFields,
    folder: z
      .string()
      .min(1)
      .max(1024)
      .describe(
        'The destination: a folder path, name or ID, or "none" for no folder'
      ),
  }),
  output: z.object({
    moved: z.number().describe('Files now in the destination'),
    folder: z
      .string()
      .optional()
      .describe(
        'The destination path; absent when the files were taken out of folders'
      ),
  }),
  async run(args, { principal }) {
    const userId = principal.user.id
    const folder = isNone(args.folder)
      ? null
      : pickFolder(await accountFolders(userId), args.folder)
    // The service only says that some file is unavailable; this says which.
    const { ids } = await chosenFiles(userId, args)
    const { unique, found } = await ownFilesById(principal, ids)
    auditFiles([...found.values()])
    const missing = unique.filter((id) => !found.has(id))
    if (missing.length)
      throw new ToolError(
        `Nothing was moved: no file of this account has the ID ${missing.join(', ')}. Use search_files to find the files, then move them again.`
      )
    const moved = await folderChange(() =>
      moveFilesToFolder(userId, {
        fileIds: unique,
        folderId: folder?.id ?? null,
      })
    )
    return { structured: compact({ moved, folder: folder?.path }) }
  },
})

const renameFileTool = defineTool({
  name: 'rename_file',
  description:
    "Change a file's name as Flare shows it and downloads are saved under. Its links stay the same, and so does its extension: leave the extension out and the file keeps the one it has.",
  input: z.strictObject({
    file: fileReference,
    name: z.string().min(1).max(255).describe('Such as "Q3 report.pdf"'),
  }),
  output: z.object({
    id: z.string(),
    name: z.string(),
    previous_name: z.string(),
  }),
  async run(args, { principal }) {
    const file = await ownFile(principal, args.file, {
      id: true,
      name: true,
      userId: true,
    })
    setAuditTarget({ type: 'file', id: file.id, name: file.name })
    const { name } = fileNameSchema.parse({ name: args.name })
    const extension = renameExtension(file.name)
    // Read again with the extension, which can make the name too long.
    const full =
      extension && !renameExtension(name)
        ? fileNameSchema.parse({ name: `${name}${extension}` }).name
        : name
    return {
      structured: {
        ...(await renameFile(principal.user.id, file.id, full)),
        previous_name: file.name,
      },
    }
  },
})

/** Tags one call may add, and may remove. */
const TAGS_PER_CALL = 10

const tagList = z.array(z.string().min(1).max(200)).min(1).max(TAGS_PER_CALL)

/** The tags a list of names and IDs means, each once, read from the account once. */
async function distinctTags(userId: string, values: readonly string[] = []) {
  const tags = await pickTags(userId, values)
  return [...new Map(tags.map((tag) => [tag.id, tag])).values()]
}

const tagFiles = defineTool({
  name: 'tag_files',
  description: `Put tags on files, take tags off them, or both: give \`add\`, \`remove\` or both, up to ${TAGS_PER_CALL} tags each. ${SELECTING} The tags must exist; see them with list_tags and create one with save_tag. A file that already has a tag being added, or lacks one being removed, stays as it is. Taking a tag off by hand also keeps that tag's rule from putting it back on the file. Files named by ID are answered with the tags they have afterwards.`,
  input: z.strictObject({
    ...selectionFields,
    add: tagList.optional().describe('Tags to put on the files: names or IDs'),
    remove: tagList
      .optional()
      .describe('Tags to take off the files: names or IDs'),
  }),
  output: z.object(
    batchAnswer(
      fileResult.extend({
        tags: z
          .array(z.string())
          .optional()
          .describe('The tags the file has after the change'),
      })
    )
  ),
  async run(args, { principal, recheck }) {
    const userId = principal.user.id
    const add = await distinctTags(userId, args.add)
    // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- tags to add are resolved first so their refusal comes before those to remove
    const remove = await distinctTags(userId, args.remove)
    if (!add.length && !remove.length)
      throw new ToolError(
        'Give `add`, `remove` or both: the tags to put on the files or take off them.'
      )
    const twice = add.find((tag) => remove.some(({ id }) => id === tag.id))
    if (twice)
      throw new ToolError(
        `The tag "${twice.name}" is in both \`add\` and \`remove\`. Name it in one of them.`
      )

    const { ids, matching } = await chosenFiles(userId, args)
    const { unique, found } = await ownFilesById(principal, ids)
    auditFiles([...found.values()])
    const owned = unique.filter((id) => found.has(id))
    const tags = new Map<string, string[]>()
    if (owned.length) {
      // The service changes one tag on every file or on none, so a tag that
      // fails stops the call and says what was already done.
      const done: string[] = []
      for (const [action, list] of [
        ['add', add],
        ['remove', remove],
      ] as const)
        for (const tag of list) {
          try {
            // react-doctor-disable-next-line react-doctor/async-await-in-loop -- tag changes lock the same account and stop at the first failure
            await prisma.$transaction((tx) => recheck(tx))
            await tagChange(() =>
              changeFileTags(userId, { fileIds: owned, tagId: tag.id, action })
            )
          } catch (error) {
            const denied = error instanceof ToolError
            if (!denied && !(error instanceof HttpError)) throw error
            throw new ToolError(
              `Could not ${action} the tag "${tag.name}": ${error.message} ${
                done.length
                  ? `Already done in this call: ${done.join(', ')}.`
                  : 'No file was changed.'
              } Check the files with search_files, then try again.`,
              denied ? error.outcome : undefined
            )
          }
          done.push(`${action === 'add' ? 'added' : 'removed'} "${tag.name}"`)
        }
      if (matching) return { structured: { matched: { ok: owned.length } } }
      try {
        for (const file of await fileTagMembership(userId, owned))
          tags.set(
            file.id,
            file.tags.map((tag) => tag.name)
          )
      } catch (error) {
        // The change is done. A file deleted since costs only the tag lists.
        if (!(error instanceof HttpError)) throw error
      }
    }
    return {
      structured: {
        results: settled(
          unique.map((id) => {
            const file = found.get(id)
            return file
              ? compact({ id, name: file.name, ok: true, tags: tags.get(id) })
              : { id, ok: false, error: NOT_OWN }
          }),
          'No file was changed.'
        ),
      },
    }
  },
})

const EXPIRY_ACTIONS = {
  delete: ExpiryAction.DELETE,
  make_private: ExpiryAction.SET_PRIVATE,
} as const

const expiryAction = z.enum(['delete', 'make_private'])

const setFileExpiry = defineTool({
  name: 'set_file_expiry',
  description: `Schedule what happens to files at a time you choose, or cancel that. ${SELECTING} With \`action: "delete"\` the files are deleted permanently at \`expires_at\`; with \`action: "make_private"\` they become private then and are kept. A new schedule replaces the one a file has, and \`expires_at: null\` cancels it. Scheduling a deletion needs a connection that may delete files, and "make_private" one that may change sharing; cancelling needs neither.`,
  input: z.strictObject({
    ...selectionFields,
    expires_at: z
      .string()
      .max(64)
      .nullable()
      .describe(
        'A future ISO 8601 time with offset, such as 2027-01-31T18:00:00Z; null cancels the expiry'
      ),
    action: expiryAction
      .optional()
      .describe('What happens at that time; required with a time'),
  }),
  output: z.object({
    expires_at: z
      .string()
      .optional()
      .describe('The scheduled time in UTC; absent after cancelling'),
    action: expiryAction.optional(),
    ...batchAnswer(
      fileResult.extend({
        cancelled: z
          .boolean()
          .optional()
          .describe('After cancelling: false when the file had no expiry'),
      })
    ),
  }),
  async run(args, context) {
    const { user } = context.principal
    const { expires_at: expiresAt, action } = args
    if (expiresAt === null) {
      if (action)
        throw new ToolError(
          '`expires_at: null` cancels the expiry, so `action` does not apply. Leave `action` out to cancel; to delete files now, use delete_files.'
        )
      return {
        structured: await eachFile(
          context,
          await chosenFiles(user.id, args),
          'No expiry was cancelled.',
          async (file) => ({
            cancelled: await cancelFileExpiration(user.id, file.id),
          })
        ),
      }
    }
    if (!action)
      throw new ToolError(
        'Say what happens at that time: `action` "delete" (permanent) or "make_private".'
      )
    // What the expiry does when it runs must be allowed now, before any
    // file is scheduled.
    context.requireEffect(action)
    const scheduled: Date[] = []
    const answer = await eachFile(
      context,
      await chosenFiles(user.id, args),
      'No expiry was scheduled.',
      async (file) => {
        scheduled.push(
          await scheduleFileExpiration(user, file.id, {
            expiresAt,
            action: EXPIRY_ACTIONS[action],
          })
        )
      }
    )
    return {
      structured: {
        expires_at: scheduled[0].toISOString(),
        action,
        ...answer,
      },
    }
  },
})

const VISIBILITY = { public: 'PUBLIC', private: 'PRIVATE' } as const

const visibility = z.enum(['public', 'private'])

const setFileSharing = defineTool({
  name: 'set_file_sharing',
  moderation: true,
  description: `Change who can open files. ${SELECTING} \`visibility\` "public" lets anyone with the link open a file; "private" lets only the signed-in owner. \`password\` makes visitors enter one, and \`password: null\` removes it. Give either or both. Making a file public or removing its password exposes it to everyone who has the link, and making it private cuts off everyone using the link. Files named by ID are answered with their new state and share URL; a password is never returned. With \`account\`, the files are that account's, named by ID and changed as a moderator.`,
  input: z.strictObject({
    ...selectionFields,
    visibility: visibility.optional(),
    password: z
      .string()
      .max(1000)
      .nullable()
      .optional()
      .describe(
        `A new password of at least ${FILE_PASSWORD_MIN_LENGTH} characters; null removes the password`
      ),
  }),
  output: z.object(
    batchAnswer(
      fileResult.extend({
        visibility: visibility.optional(),
        has_password: z.boolean().optional(),
        url: z
          .string()
          .optional()
          .describe('The share page; private files need the owner signed in'),
      })
    )
  ),
  async run(args, context) {
    const { origin } = context
    if (args.visibility === undefined && args.password === undefined)
      throw new ToolError(
        'Give `visibility`, `password` or both: what to change about the files.'
      )
    // Checked once, as the route checks its body, so a password that is too
    // short changes no file.
    const { password, ...rest } = fileSettingsSchema.parse({
      ...(args.visibility && { visibility: VISIBILITY[args.visibility] }),
      ...(args.password !== undefined && { password: args.password }),
    })
    const { authority, ...owner } = await batchAuthority(context, args)
    const chosen = await chosenFiles(owner.userId, args)
    // Hashed once for all of them: it takes longer than the rest by far.
    const settings =
      password === undefined
        ? rest
        : { ...rest, passwordHash: await hashFilePassword(password) }
    const answer = await eachFile(
      context,
      chosen,
      'No file was changed.',
      async ({ id }) => {
        const file = await updateFileSettings(authority, id, settings)
        return {
          visibility:
            file.visibility === 'PRIVATE'
              ? ('private' as const)
              : ('public' as const),
          has_password: file.hasPassword,
          url: fileUrls(file, { origin }).page,
        }
      },
      owner
    )
    return { structured: answer }
  },
})

const deleteFiles = defineTool({
  name: 'delete_files',
  moderation: true,
  description: `Permanently delete files. ${SELECTING} Flare has no trash: a deleted file, its contents and its link cannot be recovered, so look at the files with get_file or search_files first. To remove files later instead, use set_file_expiry. With \`account\`, the files are that account's, named by ID and deleted as a moderator.`,
  input: z.strictObject(selectionFields),
  output: z.object(batchAnswer(fileResult)),
  async run(args, context) {
    const { authority, ...owner } = await batchAuthority(context, args)
    return {
      structured: await eachFile(
        context,
        await chosenFiles(owner.userId, args),
        'No file was deleted.',
        async ({ id }) => deleteFile(authority, id),
        owner
      ),
    }
  },
})

export const organizeTools = [
  renameFileTool,
  moveFiles,
  tagFiles,
  setFileExpiry,
  setFileSharing,
  deleteFiles,
]
