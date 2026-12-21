import { setAuditTarget } from '@/lib/audit'
import { pgQuery, shouldUsePgFastPath } from '@/lib/database/pg'
import { routes } from '@/lib/http/route'
import { followShortLink } from '@/lib/links/service'

type Context = { params: Promise<{ shortCode: string }> }

const api = routes('/u/[shortCode]', {
  failure: { message: 'Internal server error' },
})

async function followShortLinkFast(shortCode: string): Promise<string | null> {
  if (!shouldUsePgFastPath()) {
    return followShortLink(shortCode)
  }
  const { rows } = await pgQuery<{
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
  const link = rows[0]
  if (!link) return null
  setAuditTarget({ type: 'link', id: link.id, name: link.shortCode })
  return link.targetUrl
}

export const GET = api(async (_request, { params }: Context) => {
  const { shortCode } = await params
  const target = await followShortLinkFast(shortCode)
  return target
    ? new Response(null, { status: 307, headers: { Location: target } })
    : new Response(null, { status: 404 })
})
