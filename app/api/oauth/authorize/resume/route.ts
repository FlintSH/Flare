import { routes } from '@/lib/http/route'
import { mcpEnabled } from '@/lib/mcp/settings'
import { AUDIT_CATEGORY, AUTHORIZE_PATH } from '@/lib/oauth/constants'
import { clearedCookies, pendingQuery } from '@/lib/oauth/cookies'
import { browserRoutes, redirectTo } from '@/lib/oauth/http'
import { issuer } from '@/lib/oauth/urls'

const pages = routes('/api/oauth/authorize/resume', {
  ...browserRoutes,
  // One hop of a sign-in that the authorize endpoint records.
  audit: {
    action: 'oauth.authorize.resume',
    category: AUDIT_CATEGORY,
    skipSuccess: true,
  },
})

/**
 * Continues a sign-in for an agent that waited while the person signed in.
 * It clears both cookies, so it happens once, also while the MCP server is
 * off. The authorize endpoint checks the stored query as if the client had
 * just sent it, and nothing in the cookie can lead anywhere else.
 */
export const GET = pages(async (request) => {
  const query = (await mcpEnabled()) ? pendingQuery(request) : null
  return redirectTo(
    query ? `${AUTHORIZE_PATH}?${query}` : '/dashboard',
    clearedCookies(issuer(request).startsWith('https:'))
  )
})
