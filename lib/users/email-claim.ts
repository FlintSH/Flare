import type { Prisma } from '@prisma/client'

import { lockEmailAddress } from '@/lib/database/locks'

type Lookup = Pick<Prisma.TransactionClient, 'user'>

/**
 * The same address in any letter case. Prisma compares insensitively with
 * ILIKE, so LIKE's `\`, `%` and `_` are escaped to stay literal characters.
 */
function sameAddress(email: string) {
  return {
    equals: email.trim().replace(/[\\%_]/g, (character) => `\\${character}`),
    mode: 'insensitive' as const,
  }
}

/**
 * The one account using an address in any letter case, or null when none or
 * several do: older accounts can hold addresses that differ only in letter
 * case, and such an address identifies nobody.
 */
export async function findAccountByEmail<Select extends Prisma.UserSelect>(
  db: Lookup,
  email: string,
  select: Select
) {
  if (email.includes('\0')) return null
  const matches = await db.user.findMany({
    where: { email: sameAddress(email) },
    select,
    take: 2,
  })
  return matches.length === 1 ? matches[0] : null
}

/**
 * The account a typed sign-in address names: the one holding it exactly as
 * written, otherwise the only one using it in any letter case.
 */
export async function findSignInAccount<Select extends Prisma.UserSelect>(
  db: Lookup,
  email: string,
  select: Select
) {
  if (email.includes('\0')) return null
  return (
    (await db.user.findUnique({ where: { email }, select })) ??
    (await findAccountByEmail(db, email, select))
  )
}

/**
 * Holds a sign-in address until the transaction ends and says whether it is
 * free for `accountId` (or a new account): no other account may use it in any
 * letter case.
 */
export async function claimEmail(
  tx: Prisma.TransactionClient,
  email: string,
  accountId?: string
) {
  if (email.includes('\0')) return false
  await lockEmailAddress(tx, email)
  const holder = await tx.user.findFirst({
    where: {
      ...(accountId ? { id: { not: accountId } } : {}),
      email: sameAddress(email),
    },
    select: { id: true },
  })
  return !holder
}
