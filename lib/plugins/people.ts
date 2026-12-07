/**
 * Plugins people turn on for themselves. An administrator sets a plugin to
 * run for the people who turn it on (`audience: OPT_IN`); each of them then
 * has a `PluginUser` row with whether it's on for them, their own settings,
 * and its health for them.
 */
import type { Prisma } from '@prisma/client'

/**
 * The order plugins run in: those for everyone, then those people turn on,
 * each group in the administrators' order. The Plugins page lists them so.
 * PostgreSQL sorts an enum in the order it declares its values, and
 * `PluginAudience` declares EVERYONE first.
 */
export const RUN_ORDER = [
  { audience: 'asc' },
  { position: 'asc' },
  { createdAt: 'asc' },
] satisfies Prisma.PluginOrderByWithRelationInput[]

/** The plugins that run for `userId`: those for everyone, and those they turned on. */
export function pluginsFor(userId: string) {
  return {
    OR: [
      { audience: 'EVERYONE' },
      { audience: 'OPT_IN', people: { some: { userId, on: true } } },
    ],
  } satisfies Prisma.PluginWhereInput
}
