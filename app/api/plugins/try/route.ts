import { z } from 'zod'

import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { EXAMPLES } from '@/lib/plugins/examples'
import { testPlugin } from '@/lib/plugins/service'

const api = routes('/api/plugins/try', {
  failure: { message: 'Failed to run the plugin’s tests' },
})

const trySchema = z.union([
  z.strictObject({
    example: z.enum(EXAMPLES),
    settings: z.record(z.string(), z.unknown()).optional(),
  }),
  z.strictObject({
    pluginId: z.string().min(1).max(64),
    settings: z.record(z.string(), z.unknown()).optional(),
  }),
])

/**
 * Runs a plugin's own tests as a simulation: nothing is sent, stored or
 * changed. One at a time for each person; 429 while the line is full.
 */
export const POST = api(async (request) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.managePlugins
  )
  return testPlugin(
    user.id,
    await readJson(request, trySchema, { limit: 64 * 1024 })
  )
})
