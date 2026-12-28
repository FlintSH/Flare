import type { Prisma } from '@prisma/client'
import { createHash } from 'node:crypto'

import { lockUserRow } from '@/lib/database/locks'
import { isLinkToken, newLinkToken } from '@/lib/security/link-token'

import { EmailHttpError } from './errors'
import type { EmailTokenPurpose } from './links'

export function hashEmailToken(token: string) {
  return createHash('sha256').update(token).digest('hex')
}

export async function issueEmailToken(
  tx: Prisma.TransactionClient,
  input: {
    userId: string
    email: string
    purpose: EmailTokenPurpose
    expiresAt: Date
  }
) {
  const token = newLinkToken()
  await invalidateEmailTokens(tx, input.userId, [input.purpose])
  const record = await tx.emailToken.create({
    data: { ...input, tokenHash: hashEmailToken(token) },
  })
  return { token, record }
}

export async function consumeEmailToken(
  tx: Prisma.TransactionClient,
  token: string,
  purposes: EmailTokenPurpose[]
) {
  if (!isLinkToken(token))
    throw new EmailHttpError('This email link is invalid or expired.')
  const record = await tx.emailToken.findUnique({
    where: { tokenHash: hashEmailToken(token) },
  })
  if (
    !record ||
    record.consumedAt ||
    record.expiresAt <= new Date() ||
    !purposes.includes(record.purpose as EmailTokenPurpose)
  ) {
    throw new EmailHttpError('This email link is invalid or expired.')
  }
  // Account mutations and issuance take the same lock before touching tokens.
  await lockUserRow(tx, record.userId)
  const consumed = await tx.emailToken.updateMany({
    where: { id: record.id, consumedAt: null, expiresAt: { gt: new Date() } },
    data: { consumedAt: new Date() },
  })
  if (consumed.count !== 1)
    throw new EmailHttpError('This email link is invalid or expired.')
  return record
}

export async function invalidateEmailTokens(
  tx: Prisma.TransactionClient,
  userId: string,
  purposes?: readonly EmailTokenPurpose[]
) {
  await tx.emailToken.updateMany({
    where: {
      userId,
      ...(purposes && { purpose: { in: [...purposes] } }),
      consumedAt: null,
    },
    data: { consumedAt: new Date() },
  })
}
