import type { Prisma } from '@prisma/client'

import { prisma } from './prisma'

/** Keep related reads on one snapshot even if a writer commits between them. */
export function readSnapshot<T>(
  read: (tx: Prisma.TransactionClient) => Promise<T>
): Promise<T> {
  return prisma.$transaction(read, { isolationLevel: 'RepeatableRead' })
}
