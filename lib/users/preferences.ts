import type { InputJsonValue } from '@prisma/client/runtime/library'

import { lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'

/** The parts of an account's preferences, each saved by its own setting. */
export type PreferencePart = 'customization' | 'embed' | 'tips'

/**
 * Saves one part of an account's preferences and leaves the others as they
 * are. The account row is locked, so two saves cannot drop each other's part.
 * `value` replaces the part, or, as a function, is handed the part as it
 * stands under the lock and answers what to save, so a change to some of it
 * keeps what another save wrote meanwhile. Answers what was saved.
 */
export async function savePreference(
  userId: string,
  part: PreferencePart,
  value: InputJsonValue | ((current: unknown) => InputJsonValue)
): Promise<InputJsonValue> {
  return prisma.$transaction(async (tx) => {
    await lockUserRow(tx, userId)
    const user = await tx.user.findUniqueOrThrow({
      where: { id: userId },
      select: { preferences: true },
    })
    const previous =
      user.preferences &&
      typeof user.preferences === 'object' &&
      !Array.isArray(user.preferences)
        ? user.preferences
        : {}
    const saved =
      typeof value === 'function'
        ? value((previous as Record<string, unknown>)[part])
        : value
    await tx.user.update({
      where: { id: userId },
      data: { preferences: { ...previous, [part]: saved } as InputJsonValue },
    })
    return saved
  })
}
