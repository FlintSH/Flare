import { z } from 'zod'

import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { getPlugin, removePlugin, updatePlugin } from '@/lib/plugins/service'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/plugins/[id]', {
  failure: { message: 'Failed to update plugin' },
})

export const GET = api(
  async (request, { params }: Context) => {
    await requireSession(request, ADMIN_PERMISSIONS.managePlugins)
    return getPlugin((await params).id)
  },
  { failure: { message: 'Failed to load plugin' } }
)

const updateSchema = z
  .strictObject({
    enabled: z.boolean().optional(),
    /** Who it runs for: everyone, or the people who turn it on in their profile. */
    audience: z.enum(['everyone', 'opt-in']).optional(),
    /** Values by setting name; null clears one back to its default. */
    settings: z.record(z.string(), z.unknown()).optional(),
    /** Upload checks run in order; move this one a place. */
    move: z.enum(['up', 'down']).optional(),
    /** Lets a paused background hook run again; held runs stay held. */
    resume: z.literal(true).optional(),
    /** Puts paused actions back in file menus. */
    resumeActions: z.literal(true).optional(),
    /** Sends or skips the background runs held while it was off or paused. */
    held: z.enum(['send', 'skip']).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Nothing to change.')

export const PATCH = api(async (request, { params }: Context) => {
  await requireSession(request, ADMIN_PERMISSIONS.managePlugins)
  return updatePlugin(
    (await params).id,
    await readJson(request, updateSchema, { limit: 64 * 1024 })
  )
})

export const DELETE = api(
  async (request, { params }: Context) => {
    await requireSession(request, ADMIN_PERMISSIONS.managePlugins)
    await removePlugin((await params).id)
    return { success: true }
  },
  { failure: { message: 'Failed to remove plugin' } }
)
