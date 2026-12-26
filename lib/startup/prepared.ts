import path from 'node:path'

import {
  failedRows,
  pendingMigrations,
  readHistory,
  readMigrations,
} from '@/lib/database/migrations/history'
import { prisma } from '@/lib/database/prisma'
import { isPasswordHash } from '@/lib/security/password-hash'

async function nothingToDo(): Promise<boolean> {
  // From Flare's folder, where the image starts it. Elsewhere there are none.
  const migrations = await readMigrations(path.join('prisma', 'migrations'))
  const history = await readHistory(prisma)
  if (
    migrations.length === 0 ||
    !history ||
    failedRows(history).length > 0 ||
    pendingMigrations(migrations, history).length > 0
  )
    return false
  const files = await prisma.file.findMany({
    where: { password: { not: null } },
    select: { password: true },
  })
  return files.every(({ password }) => !password || isPasswordHash(password))
}

/** Whether server/prepare.ts would find nothing to do. */
export async function isPrepared(): Promise<boolean> {
  const prepared = await nothingToDo().catch(() => false)
  // prepare.ts connects next, and the database may not allow a second
  // connection. The server opens its own again when it needs one.
  if (!prepared) await prisma.$disconnect().catch(() => {})
  return prepared
}
