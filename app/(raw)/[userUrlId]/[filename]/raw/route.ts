import { authorizeFile, serveFile } from '@/lib/files/delivery'
import { fileRequester, withFileAdmission } from '@/lib/files/stream-guard'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'

type Context = { params: Promise<{ userUrlId: string; filename: string }> }

const api = routes('/[userUrlId]/[filename]/raw', {
  cors: 'file',
})

export const GET = api(
  (request, { params }: Context) =>
    withFileAdmission(request, async () => {
      const grant = await authorizeFile(request, await params, 'content', {
        isPaste: true,
      })
      if (grant instanceof Response) return grant
      // Pastes are written as UTF-8. Include the charset in the type used
      // for the ETag too, so browsers refresh copies cached without it.
      const { file } = grant
      const raw =
        file.isPaste && file.mimeType === 'text/plain'
          ? { ...file, mimeType: 'text/plain; charset=utf-8' }
          : file
      return serveFile(request, raw, {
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
