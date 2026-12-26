import { authorizeFile, serveFile } from '@/lib/files/delivery'
import { fileRequester, withFileAdmission } from '@/lib/files/stream-guard'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'

type Context = { params: Promise<{ path: string[] }> }

const api = routes('/api/files/[...path]', {
  cors: 'file',
})

async function serveContent(request: Request, { params }: Context) {
  return withFileAdmission(request, async () => {
    const { path } = await params
    const download =
      new URL(request.url).searchParams.get('download') === 'true'
    const grant = await authorizeFile(
      request,
      { urlPath: '/' + path.join('/') },
      'content'
    )
    if (grant instanceof Response) return grant
    const { file } = grant
    return serveFile(request, file, {
      disposition: download ? 'attachment' : 'inline',
      sandbox: true,
      // Browsers ask each time, so a video made private stops playing.
      publicCache: file.mimeType.startsWith('video/')
        ? 'public, max-age=0, must-revalidate, s-maxage=31536000'
        : 'no-cache',
      count: download ? 'downloads' : undefined,
      requester: fileRequester(request, grant.session?.user?.id),
    })
  })
}

// The downloads counter is not a separate change event, so the request event
// records whether this was a download.
export const GET = api(serveContent, {
  audit: {
    action: (request) =>
      new URL(request.url).searchParams.get('download') === 'true'
        ? 'file.download'
        : 'file.read',
    category: 'files',
  },
})

export const OPTIONS = preflight('file')
