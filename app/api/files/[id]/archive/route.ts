import {
  archiveActor,
  archiveRoutes,
  parseListingQuery,
} from '@/lib/archives/http'
import { listArchive } from '@/lib/archives/service'
import { setAuditTarget } from '@/lib/audit'
import { acceptsEncoding } from '@/lib/http/compression'
import { routes } from '@/lib/http/route'
import { actionPermissions } from '@/lib/permissions/actions'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/files/[id]/archive', archiveRoutes)

export const GET = api(
  async (request, { params }: Context) => {
    const { id } = await params
    setAuditTarget({ type: 'file', id })
    const actor = await archiveActor(request, actionPermissions('viewFiles'))
    const query = new URL(request.url).searchParams
    return listArchive(actor, id, {
      ...parseListingQuery({
        progress: query.get('progress') ?? undefined,
        after: query.get('after') ?? undefined,
      }),
      gzip: acceptsEncoding(request.headers.get('accept-encoding'), 'gzip'),
      signal: request.signal,
    })
  },
  { audit: { action: 'archive.browse', category: 'archives' } }
)
