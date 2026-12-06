import { NextResponse } from 'next/server'

import { z } from 'zod'

import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { EXAMPLES } from '@/lib/plugins/examples'
import { installExample, listPlugins } from '@/lib/plugins/service'

const api = routes('/api/plugins', {
  failure: { message: 'Failed to load plugins' },
})

export const GET = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.managePlugins)
  return listPlugins()
})

const installSchema = z.strictObject({
  example: z.enum(EXAMPLES),
  /** The source the admin reviewed. */
  sourceHash: z.string().regex(/^[a-f0-9]{64}$/),
  enabled: z.boolean(),
  settings: z.record(z.string(), z.unknown()).optional(),
})

export const POST = api(
  async (request) => {
    const { user } = await requireSession(
      request,
      ADMIN_PERMISSIONS.managePlugins
    )
    const plugin = await installExample(
      user.id,
      await readJson(request, installSchema, { limit: 64 * 1024 })
    )
    return NextResponse.json(plugin, { status: 201 })
  },
  { failure: { message: 'Failed to install plugin' } }
)
