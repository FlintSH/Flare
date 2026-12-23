import type { Prisma } from '@prisma/client'

import { changeConfig } from '@/lib/config'
import { CLASSIC_PALETTE } from '@/lib/customization/legacy-appearance'
import { lockSettings } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'

import type { AppearanceCommand } from './schema'
import { transitionAppearance } from './state'

/**
 * A caller's own last check. It runs in the saving transaction, under the
 * settings lock and before anything is saved, and refuses by throwing.
 */
export type LastCheck = (tx: Prisma.TransactionClient) => Promise<void>

export async function saveAppearance(
  command: AppearanceCommand,
  check?: LastCheck
) {
  return prisma.$transaction(async (tx) => {
    await lockSettings(tx)
    await check?.(tx)
    const saved = await changeConfig(tx, (config) => {
      const customization = transitionAppearance(
        config.settings.customization,
        command
      )
      return {
        ...config,
        settings: {
          ...config.settings,
          customization,
          // The classic colors apply while the studio theme is off, so a reset
          // returns them to Flare's defaults as well.
          appearance:
            command.action === 'reset-theme'
              ? {
                  ...config.settings.appearance,
                  theme: 'dark',
                  customColors: { ...CLASSIC_PALETTE },
                }
              : config.settings.appearance,
        },
      }
    })
    return saved.settings.customization
  })
}
