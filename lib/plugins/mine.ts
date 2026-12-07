/**
 * Profile › Plugins: the plugins someone can turn on for themselves, with
 * their own settings and how each is doing for them, and what runs for
 * everyone. Described from what each was granted, never its author's words.
 */
import type { Prisma } from '@prisma/client'

import { lockPluginChanges } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import {
  type PermissionSubject,
  hasPermission,
} from '@/lib/permissions/catalog'

import { releaseHeld } from './background'
import { type MySuggestion, mySuggestions } from './drafts'
import { FAILURE_STREAK } from './limits'
import { type SettingField, storedManifest } from './manifest'
import { RUN_ORDER } from './people'
import { personalSummary } from './policy'
import { PluginError, grantedOf, requireFilled, settingsError } from './service'
import { missingSettings, readSettings, settingsForView } from './settings'
import { pluginsOn } from './switch'

/** A plugin an administrator lets people turn on for themselves. */
export interface OfferedPlugin {
  id: string
  name: string
  version: string
  description: string | null
  icon: string | null
  /** What it does to your files, from what it was granted. */
  summary: string
  on: boolean
  /** Yours; a secret's value is `true` when one is saved, never sent back. */
  settings: Array<{ name: string; field: SettingField; value: unknown }>
  /** Required settings you haven't filled in; it can't be on until you do. */
  missingSettings: string[]
  /** When its background part paused for you after failing in a row. */
  pausedAt: string | null
  /** When its actions paused for you after failing in a row. */
  actionsPausedAt: string | null
  /** Its last checks of your uploads failed, so they aren't being checked. */
  failing: boolean
  /** Your background runs held while it's paused for you. */
  held: number
}

/** A plugin that runs for everyone, as a person's profile shows it. */
export interface EveryonePlugin {
  id: string
  name: string
  icon: string | null
  summary: string
}

export interface MyPlugins {
  offered: OfferedPlugin[]
  everyone: EveryonePlugin[]
  /** Their drafts waiting for review; null unless they suggest plugins. */
  suggestions: MySuggestion[] | null
  /** `FLARE_PLUGINS=off`: nothing runs. */
  off: boolean
}

export interface MyPluginsOptions {
  /** List their suggestions: see `suggestsPlugins`. */
  suggests?: boolean
}

/**
 * Someone who suggests plugins from their profile: they may suggest them
 * but not manage them. Administrators write them on the Plugins page.
 */
export const suggestsPlugins = (user: PermissionSubject) =>
  hasPermission(user, 'plugins.suggest') &&
  !hasPermission(user, 'plugins.manage')

const select = {
  id: true,
  name: true,
  version: true,
  manifest: true,
  granted: true,
  audience: true,
} satisfies Prisma.PluginSelect

/** The plugins that are on, with `userId`'s own row, in run order. */
function pluginRows(userId: string) {
  return prisma.plugin.findMany({
    where: { status: 'ON' },
    orderBy: RUN_ORDER,
    select: {
      ...select,
      people: {
        where: { userId },
        select: {
          on: true,
          settings: true,
          uploadFailures: true,
          pausedAt: true,
          actionsPausedAt: true,
        },
      },
    },
  })
}

/** The plugins that are on, as `userId`'s profile shows them, in run order. */
export async function myPlugins(
  userId: string,
  { suggests = false }: MyPluginsOptions = {}
): Promise<MyPlugins> {
  if (!pluginsOn())
    return { offered: [], everyone: [], suggestions: null, off: true }
  const [rows, suggestions] = await Promise.all([
    pluginRows(userId),
    suggests ? mySuggestions(userId) : null,
  ])
  const offeredIds = rows
    .filter((row) => row.audience === 'OPT_IN')
    .map((row) => row.id)
  const held = offeredIds.length
    ? await prisma.pluginRun.groupBy({
        by: ['pluginId'],
        where: {
          pluginId: { in: offeredIds },
          actorId: userId,
          status: 'HELD',
        },
        _count: { _all: true },
      })
    : []
  const heldBy = new Map(held.map((row) => [row.pluginId, row._count._all]))
  const offered: OfferedPlugin[] = []
  const everyone: EveryonePlugin[] = []
  for (const row of rows) {
    const manifest = storedManifest(row.manifest)
    const grant = grantedOf(row)
    const summary = personalSummary(
      manifest.hooks,
      grant.permissions,
      grant.network,
      manifest.actions
    )
    if (row.audience === 'EVERYONE') {
      everyone.push({
        id: row.id,
        name: row.name,
        icon: manifest.icon ?? null,
        summary,
      })
      continue
    }
    const mine = row.people[0]
    const saved = (mine?.settings ?? {}) as Record<string, unknown>
    const values = settingsForView(manifest.settings, saved)
    offered.push({
      id: row.id,
      name: row.name,
      version: row.version,
      description: manifest.description ?? null,
      icon: manifest.icon ?? null,
      summary,
      on: Boolean(mine?.on),
      settings: Object.entries(manifest.settings).map(([name, field]) => ({
        name,
        field,
        value: values[name] ?? null,
      })),
      missingSettings: missingSettings(manifest.settings, saved),
      pausedAt: mine?.pausedAt?.toISOString() ?? null,
      actionsPausedAt: mine?.actionsPausedAt?.toISOString() ?? null,
      failing: Boolean(mine?.on && mine.uploadFailures >= FAILURE_STREAK),
      held: heldBy.get(row.id) ?? 0,
    })
  }
  return { offered, everyone, suggestions, off: false }
}

export interface MyPluginChange {
  on?: boolean
  /** Values by setting name; null clears one back to its default. */
  settings?: Record<string, unknown>
  /** Lets its paused background part run again, sending or skipping the held runs. */
  resume?: 'send' | 'skip'
  /** Puts its paused actions back in your file menus. */
  resumeActions?: true
}

/**
 * Turns an offered plugin on or off for `userId`, saves their settings, or
 * resumes it for them. Turning it off skips their runs still waiting.
 */
export async function updateMyPlugin(
  userId: string,
  pluginId: string,
  input: MyPluginChange,
  options: MyPluginsOptions = {}
): Promise<MyPlugins> {
  if (!pluginsOn())
    throw new PluginError('Plugins are turned off on this server.', 409)
  await prisma.$transaction(async (tx) => {
    // The same lock as an administrator's changes: an update or a change of
    // who it runs for can't land halfway through this one.
    await lockPluginChanges(tx)
    const plugin = await tx.plugin.findUnique({
      where: { id: pluginId },
      select: { ...select, status: true },
    })
    if (!plugin || plugin.status !== 'ON' || plugin.audience !== 'OPT_IN')
      throw new PluginError('This plugin isn’t offered to you.', 404)
    const manifest = storedManifest(plugin.manifest)
    const key = { pluginId_userId: { pluginId, userId } }
    const row = await tx.pluginUser.findUnique({ where: key })
    let values = (row?.settings ?? {}) as Record<string, unknown>
    if (input.settings) {
      try {
        values = readSettings(
          manifest.settings,
          values,
          input.settings,
          grantedOf(plugin).network
        )
      } catch (error) {
        settingsError(error)
      }
    }
    const on = input.on ?? row?.on ?? false
    if (on) requireFilled(manifest, values)
    const resume = Boolean(input.resume && row?.pausedAt)
    const resumeActions = Boolean(input.resumeActions && row?.actionsPausedAt)
    const changes = {
      ...(input.settings && { settings: values as Prisma.InputJsonObject }),
      ...(input.on !== undefined && {
        on: input.on,
        // Turning it back on starts a fresh streak for each part.
        ...(input.on && {
          uploadFailures: 0,
          backgroundFailures: 0,
          actionFailures: 0,
        }),
      }),
      ...(resume && { pausedAt: null, backgroundFailures: 0 }),
      ...(resumeActions && { actionsPausedAt: null, actionFailures: 0 }),
    }
    if (row) {
      if (Object.keys(changes).length)
        await tx.pluginUser.update({ where: key, data: changes })
    } else
      await tx.pluginUser.create({
        data: {
          pluginId,
          userId,
          on,
          settings: values as Prisma.InputJsonObject,
        },
      })
    if (input.on === false)
      await tx.pluginRun.updateMany({
        where: {
          pluginId,
          actorId: userId,
          status: { in: ['PENDING', 'HELD'] },
        },
        data: {
          status: 'SKIPPED',
          errorCode: 'person-off',
          finishedAt: new Date(),
        },
      })
    else if (resume && input.resume)
      await releaseHeld(tx, pluginId, input.resume, userId)
  })
  return myPlugins(userId, options)
}
