import type { PrismaClient } from '@prisma/client'

import { hashPassword, isPasswordHash } from '@/lib/security/password-hash'

/**
 * Hashes file passwords still stored as plain text, as the first releases
 * did. It runs on every start and skips the ones that are hashed.
 */
export async function hashFilePasswords(
  client: PrismaClient,
  signal?: AbortSignal
): Promise<void> {
  const files = await client.file.findMany({
    where: { password: { not: null } },
    select: { id: true, name: true, password: true },
  })

  let hashed = 0
  let failed = 0
  for (const { id, name, password } of files) {
    signal?.throwIfAborted()
    if (!password || isPasswordHash(password)) continue
    try {
      // Each hash takes a core and 19 MB on purpose, so one at a time.
      const hash = await hashPassword(password)
      // Its owner may have set a new password in the meantime.
      await client.file.updateMany({
        where: { id, password },
        data: { password: hash },
      })
      hashed++
    } catch (error) {
      console.error(`Error processing file ${name}:`, (error as Error).message)
      failed++
    }
  }

  if (hashed > 0) console.log(`Hashed ${hashed} file passwords`)
  // Flare checks file passwords only against password hashes, so a file left
  // unhashed can't be opened with its password until a later start hashes
  // it. One unreadable row shouldn't keep the instance from starting.
  if (failed > 0)
    console.error(`Could not hash ${failed} of ${files.length} file passwords`)
}
