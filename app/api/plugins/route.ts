import { NextResponse } from 'next/server'

import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { installPlugin } from '@/lib/plugins/install'
import { SOURCE_BODY_LIMIT, installInput } from '@/lib/plugins/requests'
import { listPlugins } from '@/lib/plugins/service'

const api = routes('/api/plugins', {
  failure: { message: 'Failed to load plugins' },
})

export const GET = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.managePlugins)
  return listPlugins()
})

export const POST = api(
  async (request) => {
    const { user } = await requireSession(
      request,
      ADMIN_PERMISSIONS.managePlugins
    )
    // An example, a link the server fetches, or a file's or the editor's source.
    const plugin = await installPlugin(
      user.id,
      await readJson(request, installInput, { limit: SOURCE_BODY_LIMIT })
    )
    return NextResponse.json(plugin, { status: 201 })
  },
  { failure: { message: 'Failed to install plugin' } }
)
