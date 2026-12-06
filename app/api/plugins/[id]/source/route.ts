import { prisma } from '@/lib/database/prisma'
import { requireSession } from '@/lib/http/access'
import { HttpError } from '@/lib/http/errors'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/plugins/[id]/source', {
  failure: { message: 'Failed to download plugin' },
})

/** The plugin's source file as installed: what you share. */
export const GET = api(async (request, { params }: Context) => {
  await requireSession(request, ADMIN_PERMISSIONS.managePlugins)
  const plugin = await prisma.plugin.findUnique({
    where: { id: (await params).id },
    select: { key: true, source: true },
  })
  if (!plugin) throw new HttpError(404, 'Plugin not found.')
  return new Response(plugin.source, {
    headers: {
      'Content-Type': 'text/plain; charset=utf-8',
      'Content-Disposition': `attachment; filename="${plugin.key}.ts"`,
      'Cache-Control': 'private, no-store',
    },
  })
})
