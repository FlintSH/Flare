import { routes } from '@/lib/http/route'
import { followShortLink } from '@/lib/links/service'

type Context = { params: Promise<{ shortCode: string }> }

const api = routes('/u/[shortCode]')

export const GET = api(async (_request, { params }: Context) => {
  const { shortCode } = await params
  const target = await followShortLink(shortCode)
  // Links are stored as typed. A header holds bytes: Bun refuses characters
  // past U+00FF and sends Latin-1 ones as single bytes. `new URL`
  // percent-encodes the address, as earlier versions' redirects did.
  return target
    ? new Response(null, {
        status: 307,
        headers: { Location: new URL(target).href },
      })
    : new Response(null, { status: 404 })
})
