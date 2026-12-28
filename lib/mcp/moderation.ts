import * as z from 'zod'

import { escapeLike } from '@/lib/database/like'
import { prisma } from '@/lib/database/prisma'
import { findUserSummary, userSummarySelect } from '@/lib/users/admin'

import { ToolError } from './tool'

/** The argument that puts a tool in moderator mode. */
export const ACCOUNT_ARGUMENT = 'account'

/** One account, as `resolveAccount` finds it. */
export type AccountSummary = NonNullable<
  Awaited<ReturnType<typeof findUserSummary>>
>

const accountArgument = z
  .string()
  .trim()
  .min(1)
  .max(320)
  .describe(
    "Act on this account's content as a moderator: its user ID, name or email. Leave it out to act on your own."
  )

/**
 * `input` with the `account` argument, for a connection that may moderate
 * with the tool, and for every call (see `buildServer`). It is required
 * where the connection may not use the tool on its own content, so the
 * listed schema says so.
 */
export function withAccountArgument(input: z.ZodObject, required: boolean) {
  return input.extend({
    [ACCOUNT_ARGUMENT]: required ? accountArgument : accountArgument.optional(),
  })
}

const notFound = () =>
  new ToolError(
    'No account has that user ID, name or email. Check it, or use the user ID.'
  )
const ambiguous = () =>
  new ToolError(
    'More than one account matches. Name the account by its user ID instead.'
  )

/**
 * The one account `reference` names: by user ID, then email, then name. One
 * that several accounts share is refused rather than guessed, since anyone
 * can choose their name, and no refusal names an account.
 */
export async function resolveAccount(
  reference: string
): Promise<AccountSummary> {
  const value = reference.trim()
  if (!value || value.includes('\0')) throw notFound()
  const byId = await findUserSummary({ id: value })
  if (byId) return byId
  const byEmail = await findUserSummary({ email: value })
  if (byEmail) return byEmail
  const literal = escapeLike(value)
  for (const field of ['email', 'name'] as const) {
    const matches = await prisma.user.findMany({
      where: { [field]: { equals: literal, mode: 'insensitive' } },
      select: userSummarySelect,
      take: 2,
    })
    if (matches.length > 1) throw ambiguous()
    if (matches[0]) return matches[0]
  }
  throw notFound()
}
