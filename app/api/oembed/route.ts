import { getConfig } from '@/lib/config'
import { embedFileFields, fileEmbedCard } from '@/lib/embeds/file-embed'
import { requestOrigin } from '@/lib/embeds/origin'
import { ownerEmbed } from '@/lib/embeds/owner'
import { findFile } from '@/lib/files/delivery'
import { expiryPassed } from '@/lib/files/expiry-notice'
import { canonicalPath } from '@/lib/http/canonical-path'
import { HttpError } from '@/lib/http/errors'
import { routes } from '@/lib/http/route'
import { isSharePagePath } from '@/lib/middleware/constants'

const api = routes('/api/oembed')

/** The owner ID and name in a share link, or null when it isn't one. */
function shareLink(url: string | null, origin: string) {
  if (!url) return null
  try {
    const base = new URL(`${origin}/`)
    const link = new URL(url, base)
    if (
      link.origin !== base.origin ||
      link.username ||
      link.password ||
      !link.pathname.startsWith(base.pathname)
    )
      return null
    const path = `/${link.pathname.slice(base.pathname.length)}`
    const pathname = canonicalPath(path) ?? path
    if (!isSharePagePath(pathname) || /%00|%2f/i.test(pathname)) return null
    const segments = pathname.split('/')
    return {
      userUrlId: decodeURIComponent(segments[1]),
      filename: decodeURIComponent(segments[2]),
    }
  } catch {
    return null
  }
}

/**
 * The oEmbed description of a share link, which preview apps follow from the
 * page to read the author line. It answers only for a public file without a
 * password, as an anonymous visitor would see it, and says nothing the
 * file's preview doesn't.
 */
export const GET = api(async (request) => {
  const query = new URL(request.url).searchParams
  const format = query.get('format')
  if (format && format !== 'json')
    throw new HttpError(501, 'Only the json format is available.')
  const origin = requestOrigin(request.headers)
  const link = shareLink(query.get('url'), origin)
  const file = link && (await findFile(link, embedFileFields))
  if (
    !file ||
    file.visibility !== 'PUBLIC' ||
    file.password ||
    expiryPassed(file.uploadOptions)
  )
    throw new HttpError(404, 'Not found')
  const appearance = (await getConfig()).settings.customization.published
  const personal = await ownerEmbed(file, appearance.sharing)
  if (expiryPassed(file.uploadOptions)) throw new HttpError(404, 'Not found')
  const { card } = fileEmbedCard(file, appearance, personal)
  return {
    version: '1.0',
    type: 'link',
    title: card.title,
    ...(card.author ? { author_name: card.author } : {}),
    ...(card.siteName
      ? { provider_name: card.siteName, provider_url: origin }
      : {}),
  }
})
