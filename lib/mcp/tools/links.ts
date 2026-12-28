import * as z from 'zod'

import { setAuditTarget } from '@/lib/audit'
import { shortLinkInputSchema, shortLinkUpdateSchema } from '@/lib/links/schema'
import {
  createShortLink,
  deleteAccountShortLink,
  findAccountShortLink,
  listAccountShortLinks,
  updateOwnShortLink,
} from '@/lib/links/service'
import {
  type AccountShortLink,
  SHORT_CODE_MAX_LENGTH,
  shortLinkUrl,
} from '@/lib/links/url'

import { compact, decodeCursor, encodeCursor } from '../results'
import { ToolError, defineTool } from '../tool'
import { auditAccount, moderatedAccount } from './shared'

const linkRowSchema = z.object({
  id: z.string(),
  code: z.string(),
  short_url: z.string().describe('The address that redirects to the target'),
  target_url: z.string(),
  clicks: z.number().describe('Times the short URL was followed'),
  created_at: z.string(),
})

function linkRow(link: AccountShortLink, origin: string) {
  return {
    id: link.id,
    code: link.shortCode,
    short_url: shortLinkUrl(link.shortCode, origin),
    target_url: link.targetUrl,
    clicks: link.clicks,
    created_at: link.createdAt,
  }
}

const listShortLinks = defineTool({
  name: 'list_short_links',
  description:
    "The short links of this account, newest first: each short URL, where it leads, how often it was followed and when it was made. Returns one page; pass `next_cursor` back as `cursor`, with the same `query`, for the next. With `account`, that account's links.",
  input: z.object({
    query: z
      .string()
      .max(200)
      .optional()
      .describe('Part of a short code or of a target URL'),
    limit: z.number().int().min(1).max(100).optional().describe('Default 20'),
    cursor: z.string().max(200).optional(),
  }),
  output: z.object({
    links: z.array(linkRowSchema),
    total: z.number().describe('Links matching, across all pages'),
    next_cursor: z.string().optional(),
  }),
  async run(args, context) {
    const offset = decodeCursor(args.cursor)
    const limit = args.limit ?? 20
    const account = await moderatedAccount(context)
    if (account) auditAccount(account)
    const { urls, pagination } = await listAccountShortLinks(
      account?.id ?? context.principal.user.id,
      { offset, limit, search: args.query?.trim() ?? '' }
    )
    const next = offset + limit
    return {
      structured: compact({
        links: urls.map((link) => linkRow(link, context.origin)),
        total: pagination.total,
        next_cursor: next < pagination.total ? encodeCursor(next) : undefined,
      }),
    }
  },
})

const linkTargetUrl = z
  .string()
  .max(2048)
  .refine(
    (value) => !/[\u0000-\u001f\u007f]/.test(value),
    'URLs cannot contain control characters.'
  )

const createShortLinkTool = defineTool({
  name: 'create_short_link',
  description:
    'Shorten an http or https URL. Returns a short URL on this Flare instance that redirects anyone who opens it to the target and counts the visit. A code another link uses in any letter case is refused. The code never changes later; update_short_link changes where the link leads.',
  input: z.object({
    url: linkTargetUrl.describe('The http or https URL to shorten'),
    code: z
      .string()
      .trim()
      .max(SHORT_CODE_MAX_LENGTH)
      .regex(
        /^[A-Za-z0-9_-]*$/,
        'Endings can use letters, numbers, - and _ only.'
      )
      .optional()
      .describe(
        'The ending after /u/, such as "launch": letters, numbers, - and _. Omit for a random one'
      ),
  }),
  output: z.object({ link: linkRowSchema }),
  async run(args, { principal, origin }) {
    const { url, code } = shortLinkInputSchema.parse({
      url: args.url,
      code: args.code,
    })
    const link = await createShortLink(principal.user.id, url, code)
    setAuditTarget({ type: 'link', id: link.id, name: link.shortCode })
    return { structured: { link: linkRow(link, origin) } }
  },
})

/** The code a short URL or `/u/` path names; anything else is taken as the code itself. */
function shortCodeOf(value: string) {
  const path = /^https?:\/\//i.test(value)
    ? (URL.parse(value)?.pathname ?? value)
    : value
  return /^\/u\/([^/]+)\/?$/.exec(path)?.[1] ?? value
}

/**
 * The account's link named by its ID, code or short URL. Only that account's
 * links are searched, so someone else's answers like one that does not exist.
 */
async function pickLink(userId: string, named: string, moderating = false) {
  const value = named.trim()
  const missing = () =>
    new ToolError(
      `No short link of ${moderating ? 'that' : 'this'} account matches "${named}". Call list_short_links${moderating ? ' with the same `account`' : ''} to see them.`
    )
  if (value.includes('\0')) throw missing()
  const link = await findAccountShortLink(userId, {
    id: value,
    shortCode: shortCodeOf(value),
  })
  if (!link) throw missing()
  return link
}

const updateShortLink = defineTool({
  name: 'update_short_link',
  description:
    "Change where one of this account's short links leads. The short URL stays the same, so everyone who already has it goes to the new target from now on, and its click count is kept.",
  input: z.object({
    link: z
      .string()
      .min(1)
      .max(2048)
      .describe('The link ID, its short code, or its short URL'),
    url: linkTargetUrl.describe('The new http or https target'),
  }),
  output: z.object({
    link: linkRowSchema,
    previous_target_url: z.string().describe('Where the link led before'),
  }),
  async run(args, { principal, origin }) {
    const userId = principal.user.id
    const { url } = shortLinkUpdateSchema.parse({ url: args.url })
    const link = await pickLink(userId, args.link)
    setAuditTarget({ type: 'link', id: link.id, name: link.shortCode })
    const updated = await updateOwnShortLink(userId, link.id, url)
    return {
      structured: {
        link: linkRow(updated, origin),
        previous_target_url: link.targetUrl,
      },
    }
  },
})

const deleteShortLink = defineTool({
  name: 'delete_short_link',
  description:
    "Delete one of this account's short links. The short URL stops working at once and its click count is lost for good. The code becomes free again, for any account: a new link gets a random code unless one is chosen. With `account`, a link of that account, deleted as a moderator.",
  input: z.object({
    link: z
      .string()
      .min(1)
      .max(2048)
      .describe('The link ID, its short code, or its short URL'),
  }),
  output: z.object({
    id: z.string(),
    code: z.string(),
    target_url: z.string().describe('Where the deleted link led'),
  }),
  async run(args, context) {
    const account = await moderatedAccount(context)
    const userId = account?.id ?? context.principal.user.id
    const link = await pickLink(userId, args.link, Boolean(account))
    setAuditTarget({ type: 'link', id: link.id, name: link.shortCode })
    await deleteAccountShortLink(userId, link.id)
    return {
      structured: {
        id: link.id,
        code: link.shortCode,
        target_url: link.targetUrl,
      },
    }
  },
})

export const linksTools = [
  listShortLinks,
  createShortLinkTool,
  updateShortLink,
  deleteShortLink,
]
