import { authorizeFile, serveFile } from '@/lib/files/delivery'
import { fileRequester, withFileAdmission } from '@/lib/files/stream-guard'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'

type Context = { params: Promise<{ userUrlId: string; filename: string }> }

const api = routes('/[userUrlId]/[filename]/raw', {
  failure: { message: 'Internal server error' },
  logger: loggers.files,
  cors: 'file',
})

export const GET = api(
  (request, { params }: Context) =>
    withFileAdmission(request, async () => {
      const grant = await authorizeFile(request, await params, 'content')
      if (grant instanceof Response) return grant
      return serveFile(request, grant.file, {
        disposition: 'inline',
        sandbox: true,
        count: 'views',
        requester: fileRequester(request, grant.session?.user?.id),
        headers: {
          Connection: 'keep-alive',
          'Keep-Alive': 'timeout=300, max=1000',
        },
      })
    }),
  { audit: { action: 'file.read', category: 'files' } }
)

export const OPTIONS = preflight('file')
