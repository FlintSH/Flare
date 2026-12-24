import { skipAuditSuccess } from '@/lib/audit'
import { routes } from '@/lib/http/route'
import { AUDIT_CATEGORY } from '@/lib/oauth/constants'
import {
  OAuthError,
  POST_HEADERS,
  clientRoutes,
  openPreflight,
  readOAuthForm,
  whileOn,
} from '@/lib/oauth/http'
import { exchangeCode, refreshTokens } from '@/lib/oauth/tokens'

const api = routes('/api/oauth/token', clientRoutes)

/**
 * RFC 6749: an authorization code or a refresh token in, a token pair out.
 * Clients are public, so there is no client secret to check, and no cookie
 * is read.
 */
export const POST = whileOn(
  api(
    async (request) => {
      const fields = await readOAuthForm(request)
      switch (fields.get('grant_type')) {
        case 'authorization_code':
          return exchangeCode(fields, request)
        case 'refresh_token':
          // A connection refreshes about once an hour for as long as it is
          // used. Only a refresh that is refused is worth a line in the log.
          skipAuditSuccess()
          return refreshTokens(fields, request)
        default:
          throw new OAuthError(
            'unsupported_grant_type',
            'grant_type must be authorization_code or refresh_token.'
          )
      }
    },
    { audit: { action: 'oauth.token', category: AUDIT_CATEGORY } }
  )
)

export const OPTIONS = openPreflight('POST, OPTIONS', POST_HEADERS)
