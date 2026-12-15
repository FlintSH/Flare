import { authorizeFile, serveFile } from '@/lib/files/delivery'
import { fileRequester, withFileAdmission } from '@/lib/files/stream-guard'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'

type Context = { params: Promise<{ id: string }> }

const api = routes('/api/files/[id]/download', {
  failure: { message: 'Internal server error' },
  logger: loggers.files,
  cors: 'file',
})

/** GET takes the password as a query value, POST in a JSON body. */
const download = api(
  (request, { params }: Context) =>
    withFileAdmission(request, async () => {
      const { id } = await params
      const grant = await authorizeFile(request, { id }, 'content')
      if (grant instanceof Response) return grant
      return serveFile(request, grant.file, {
        disposition: 'attachment',
        count: 'downloads',
        signedRedirect: true,
        requester: fileRequester(request, grant.session?.user?.id),
      })
    }),
  { audit: { action: 'file.download', category: 'files' } }
)

export { download as GET, download as POST }

export const OPTIONS = preflight('file')
