import { z } from 'zod'

import { requestOrigin } from '@/lib/embeds/origin'
import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { EXAMPLES } from '@/lib/plugins/examples'
import { SOURCE_BODY_LIMIT, trialInput } from '@/lib/plugins/requests'
import { testPlugin, trySource } from '@/lib/plugins/service'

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
  /** A review's Run tests: the source being reviewed, as is. */
  z.strictObject({
    source: z
      .string()
      .min(1)
      .max(1024 * 1024),
    pluginId: z.string().min(1).max(64).optional(),
    settings: z.record(z.string(), z.unknown()).optional(),
  }),
])

const bodySchema = z.union([trialInput, ...trySchema.options])

/**
 * Runs a plugin as a simulation: the own tests of an example, an installed
 * plugin or a source under review, or, for the editor's Try it, a source as
 * it stands on a sample upload or one of your own files, then its tests. Nothing is sent, stored
 * or changed. One at a time for each person; 429 while the line is full.
 */
export const POST = api(async (request) => {
  const { user } = await requireSession(
    request,
    ADMIN_PERMISSIONS.managePlugins
  )
  const input = await readJson(request, bodySchema, {
    limit: SOURCE_BODY_LIMIT,
  })
  return 'trigger' in input
    ? trySource(user.id, input, requestOrigin(request.headers))
    : testPlugin(user.id, input)
})
