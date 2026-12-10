import { securityRoutes, securitySession } from '@/lib/auth/security/http'
import { SecurityError } from '@/lib/auth/security/shared'
import {
  listBrowserSessions,
  revokeBrowserSessions,
  revokeOtherBrowserSessions,
} from '@/lib/auth/sessions'
import { routes } from '@/lib/http/route'

export const dynamic = 'force-dynamic'

const api = routes('/api/profile/sessions', securityRoutes)

export const GET = api(async (request) => {
  const { session } = await securitySession(request)
  return listBrowserSessions(session)
})

/**
 * Every session of the caller, this one included. `?except=current` keeps
 * this one and ends the rest. Any other value is refused, so a mistyped
 * request never signs out more than it asked for.
 */
export const DELETE = api(async (request) => {
  const { session } = await securitySession(request)
  const except = new URL(request.url).searchParams.getAll('except')
  if (!except.length) return revokeBrowserSessions(session)
  if (except.length > 1 || except[0] !== 'current')
    throw new SecurityError('Invalid security request.')
  return revokeOtherBrowserSessions(session)
})
