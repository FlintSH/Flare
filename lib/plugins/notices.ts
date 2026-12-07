/**
 * Health: a part of a plugin (its upload check, its background hook, its
 * actions) that fails 10 times in a row is reported once per streak.
 * Everyone who manages plugins gets an email when email is set up, and the
 * Admin menu shows a dot by Plugins. A background hook and actions also
 * pause; an upload check never does, since a paused check would silently
 * stop refusing.
 */
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { MailLimitError, enqueueMail } from '@/lib/email/outbox'
import { renderAccountEmail } from '@/lib/email/templates'
import { loggers } from '@/lib/logger'
import { EVERYONE_ROLE } from '@/lib/permissions/policy'

import { FAILURE_STREAK } from './limits'

export type PluginPart = 'upload' | 'background' | 'actions'

const STREAKS = {
  upload: 'uploadFailures',
  background: 'backgroundFailures',
  actions: 'actionFailures',
} as const

const NOTICES = {
  upload: 'plugin_failing',
  background: 'plugin_paused',
  actions: 'plugin_actions_paused',
} as const

const MANAGERS = ['plugins.manage', 'administrator']
/** Enough for any real team; a notice is never a mass mailing. */
const MAX_RECIPIENTS = 25

const COUNTS = {
  uploadFailures: true,
  backgroundFailures: true,
  actionFailures: true,
} as const

/**
 * Whose health a run counts toward: the plugin's, or, for a plugin people
 * turn on themselves, the person's it ran for (`person`).
 */
export interface HealthOf {
  pluginId: string
  person?: string | null
}

/**
 * Counts one failure in a row for a part. Answers whether this one made the
 * streak, so its caller reports it exactly once.
 */
export async function countFailure(
  of: HealthOf,
  part: PluginPart,
  /** Counted only while this version is installed. */
  sourceHash?: string
): Promise<boolean> {
  const field = STREAKS[part]
  const data = { [field]: { increment: 1 } }
  const row = await (
    of.person
      ? prisma.pluginUser.update({
          where: {
            pluginId_userId: { pluginId: of.pluginId, userId: of.person },
            ...(sourceHash && { plugin: { sourceHash } }),
          },
          data,
          select: COUNTS,
        })
      : prisma.plugin.update({
          where: { id: of.pluginId, ...(sourceHash && { sourceHash }) },
          data,
          select: COUNTS,
        })
  ).catch(() => null)
  return row?.[field] === FAILURE_STREAK
}

/** A success ends a part's streak: the plugins' own, or one person's. */
export async function countSuccess(
  pluginIds: string[],
  part: PluginPart,
  sourceHash?: string,
  person?: string | null
) {
  if (!pluginIds.length) return
  const field = STREAKS[part]
  if (person) {
    await prisma.pluginUser.updateMany({
      where: {
        pluginId: { in: pluginIds },
        userId: person,
        [field]: { gt: 0 },
        ...(sourceHash && { plugin: { sourceHash } }),
      },
      data: { [field]: 0 },
    })
    return
  }
  await prisma.plugin.updateMany({
    where: {
      id: { in: pluginIds },
      [field]: { gt: 0 },
      ...(sourceHash && { sourceHash }),
    },
    data: { [field]: 0 },
  })
}

/** The people told about a failing plugin: who can manage plugins and has an email address. */
async function managers() {
  const everyone = await prisma.role.findUnique({
    where: { systemKey: EVERYONE_ROLE },
    select: { permissions: true },
  })
  const all = everyone?.permissions.some((key) => MANAGERS.includes(key))
  return prisma.user.findMany({
    where: {
      email: { not: null },
      ...(!all && {
        roles: { some: { permissions: { hasSome: MANAGERS } } },
      }),
    },
    select: { id: true, name: true, email: true },
    orderBy: { createdAt: 'asc' },
    take: MAX_RECIPIENTS,
  })
}

/**
 * Emails everyone who manages plugins that a part of one is failing. Never
 * throws: a notice that can't be sent is logged, and the dot in the Admin
 * menu still shows.
 */
export async function notifyFailing(
  plugin: { id: string; name: string },
  part: PluginPart
) {
  try {
    const config = await getEmailConfig()
    if (!config.enabled) return
    // The same address account messages link to.
    const url = config.publicUrl
      ? new URL(
          `/dashboard/plugins?plugin=${encodeURIComponent(plugin.id)}`,
          config.publicUrl
        ).href
      : undefined
    const people = await managers()
    for (const person of people) {
      const message = renderAccountEmail(config, {
        kind: NOTICES[part],
        recipient: person.email!,
        username: person.name || undefined,
        pluginName: plugin.name,
        url,
      })
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each message is counted against the daily limit in turn
        await prisma.$transaction((tx) =>
          enqueueMail(
            tx,
            {
              userId: person.id,
              purpose: 'plugin_failing',
              recipient: person.email!,
              ...message,
            },
            config
          )
        )
      } catch (error) {
        if (error instanceof MailLimitError) break
        throw error
      }
    }
  } catch (error) {
    loggers.plugins.warn('Could not email that a plugin is failing', {
      plugin: plugin.id,
      error: error instanceof Error ? error.message : String(error),
    })
  }
}

/** Whether any plugin needs an administrator: a paused hook or actions, or a failing check. */
export async function pluginsNeedAttention(): Promise<boolean> {
  const found = await prisma.plugin.findFirst({
    where: {
      OR: [
        { pausedAt: { not: null } },
        { actionsPausedAt: { not: null } },
        { status: 'ON', uploadFailures: { gte: FAILURE_STREAK } },
      ],
    },
    select: { id: true },
  })
  return Boolean(found)
}
