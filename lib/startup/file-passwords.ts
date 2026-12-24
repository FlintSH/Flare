import type { PrismaClient } from '@prisma/client'

import { loggers } from '@/lib/logger'
import { hashPassword, isPasswordHash } from '@/lib/security/password-hash'

const logger = loggers.startup

/**
 * Hashes file passwords still stored as plain text, as the first releases
 * did. It runs on every start, while the server already answers, and skips the
 * ones that are hashed. Until its turn, a file can't be opened with its
 * password: Flare checks one only against a hash.
 */
export async function hashFilePasswords(
  client: Pick<PrismaClient, 'file'>
): Promise<void> {
  const files = await client.file.findMany({
    where: { password: { not: null } },
    select: { id: true, name: true, password: true },
  })

  let hashed = 0
  let failed = 0
  for (const { id, name, password } of files) {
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
      logger.error('Could not hash a file password', error, { file: name })
      failed++
    }
  }

  if (hashed + failed > 0)
    logger.info('Hashed file passwords from the first releases', {
      hashed,
      failed,
    })
}
