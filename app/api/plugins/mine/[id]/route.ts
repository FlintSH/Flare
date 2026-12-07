import { z } from 'zod'

import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { suggestsPlugins, updateMyPlugin } from '@/lib/plugins/mine'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/plugins/mine/[id]', {
  failure: { message: 'Failed to update your plugin' },
})

const changeSchema = z
  .strictObject({
    on: z.boolean().optional(),
    /** Values by setting name; null clears one back to its default. */
    settings: z.record(z.string(), z.unknown()).optional(),
    /** Lets its paused background part run again, sending or skipping the held runs. */
    resume: z.enum(['send', 'skip']).optional(),
    /** Puts its paused actions back in your file menus. */
    resumeActions: z.literal(true).optional(),
  })
  .refine((body) => Object.keys(body).length > 0, 'Nothing to change.')

/**
 * Turns a plugin an administrator offers on or off for the person signed
 * in, saves their own settings for it, or resumes it for them.
 */
export const PATCH = api(async (request, { params }: Context) => {
  const { user } = await requireSession(request)
  return updateMyPlugin(
    user.id,
    (await params).id,
    await readJson(request, changeSchema, { limit: 64 * 1024 }),
    { suggests: suggestsPlugins(user) }
  )
})
