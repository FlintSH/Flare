import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { pluginTypes } from '@/lib/plugins/guide'

const api = routes('/api/plugins/types', {
  failure: { message: 'Failed to download the plugin types' },
})

/**
 * The `flare-plugin` types as this Flare has them, declaring the module
 * itself: saved into a project, they type a plugin with nothing installed.
 */
export const GET = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.managePlugins)
  return new Response(await pluginTypes('ambient'), {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': 'attachment; filename="flare-plugin.d.ts"',
      'Cache-Control': 'private, no-store',
    },
  })
})
