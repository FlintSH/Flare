import { authorizeFile } from '@/lib/files/delivery'
import { fileKind } from '@/lib/files/file-kind'
import { preflight } from '@/lib/http/cors'
import { routes } from '@/lib/http/route'

import { playbackUrl } from '../playback-url'

type Context = { params: Promise<{ userUrlId: string; filename: string }> }

const api = routes('/[userUrlId]/[filename]/media', { cors: 'file' })

/**
 * An address for a file's bytes that outlives any storage URL: each request
 * is checked, then sent to a newly signed storage URL for video and audio
 * when storage has one, and to the file's `/raw` content otherwise. Players
 * and previews that keep an address can keep this one.
 */
export const GET = api(
  async (request, { params }: Context) => {
    const grant = await authorizeFile(request, await params, 'content', {
      urlPath: true,
    })
    if (grant instanceof Response) return grant
    const { kind } = fileKind(grant.file)
    const url = await playbackUrl(grant, kind === 'video' || kind === 'audio')
    return new Response(null, {
      status: url ? 302 : 404,
      headers: {
        ...(url && { Location: url }),
        // The next request must be checked, and signed, again.
        'Cache-Control': 'private, no-store',
      },
    })
  },
  { audit: { action: 'file.read', category: 'files' } }
)

export const OPTIONS = preflight('file')
