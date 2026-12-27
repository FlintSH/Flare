import { authorizeFile } from '@/lib/files/delivery'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'

import { playbackUrl } from '../playback-url'

type Context = { params: Promise<{ userUrlId: string; filename: string }> }

const api = routes('/[userUrlId]/[filename]/direct', { cors: 'file' })

export const GET = api(
  async (request, { params }: Context) => {
    const grant = await authorizeFile(request, await params, 'lookup', {
      urlPath: true,
    })
    if (grant instanceof Response) return grant
    if (!grant.file.mimeType.startsWith('video/')) {
      return new Response(null, {
        status: 400,
        statusText: 'Not a video file',
      })
    }

    const url = await playbackUrl(grant, true)
    return url ? Response.json({ url }) : new Response(null, { status: 404 })
  },
  { audit: { action: 'file.read', category: 'files' } }
)

export const OPTIONS = preflight('file')
