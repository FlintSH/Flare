import {
  authorizeFile,
  serveFile,
  servePublicRawFast,
} from '@/lib/files/delivery'
import { fileRequester, withFileAdmission } from '@/lib/files/stream-guard'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'

type Context = { params: Promise<{ userUrlId: string; filename: string }> }

const api = routes('/[userUrlId]/[filename]/raw', {
  cors: 'file',
})

const RAW_HEADERS = {
  Connection: 'keep-alive',
  'Keep-Alive': 'timeout=300, max=1000',
}

export const GET = api(
  (request, { params }: Context) =>
    withFileAdmission(request, async () => {
      const locator = await params
      const fast = await servePublicRawFast(request, locator, {
        disposition: 'inline',
        sandbox: true,
        count: 'views',
        headers: RAW_HEADERS,
      })
      if (fast instanceof Response) return fast
      const grant = await authorizeFile(request, locator, 'content', {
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
        count: fast === 'counted' ? undefined : 'views',
        requester: fileRequester(request, grant.session?.user?.id),
        hintUrlPath: `/${locator.userUrlId}/${locator.filename}`,
        headers: RAW_HEADERS,
      })
    }),
  { audit: { action: 'file.read', category: 'files' } }
)

export const OPTIONS = preflight('file')
