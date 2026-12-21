import { setAuditTarget } from '@/lib/audit'
import { type DirectQuery, viaDirectPool } from '@/lib/database/pg'
import { routes } from '@/lib/http/route'
import { followShortLink } from '@/lib/links/service'

type Context = { params: Promise<{ shortCode: string }> }

const api = routes('/u/[shortCode]', {
  failure: { message: 'Internal server error' },
})

async function followShortLinkDirect(
  query: DirectQuery,
  shortCode: string
): Promise<string | null> {
  const [link] = await query<{
    id: string
    shortCode: string
    targetUrl: string
  }>(
    `UPDATE "ShortenedUrl"
     SET "clicks" = "clicks" + 1
     WHERE "shortCode" = $1
     RETURNING "id", "shortCode", "targetUrl"`,
    [shortCode]
  )
  if (!link) return null
  setAuditTarget({ type: 'link', id: link.id, name: link.shortCode })
  return link.targetUrl
}

export const GET = api(async (_request, { params }: Context) => {
  const { shortCode } = await params
  const target = await viaDirectPool(
    (query) => followShortLinkDirect(query, shortCode),
    () => followShortLink(shortCode),
    // The pool may have saved the click before its connection broke: look
    // the link up without counting it again.
    () => followShortLink(shortCode, { countClick: false })
  )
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
