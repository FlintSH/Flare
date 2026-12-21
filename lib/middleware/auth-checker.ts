import { getToken } from '@/lib/auth/jwt'
import { loggers } from '@/lib/logger'
import { RESUME_PATH } from '@/lib/oauth/constants'

import { resumesAgentSignIn } from './agent-sign-in'
import { isFileUrlPath } from './constants'

const logger = loggers.middleware

/**
 * A redirect to one of Flare's own paths. `Location` stays relative, as
 * Next.js sent it, so the browser keeps the scheme, host and port it used:
 * the request's URL is the internal hop's, plain `http` with whatever Host
 * the proxy passed.
 */
function redirect(target: string): Response {
  return new Response(null, { status: 307, headers: { Location: target } })
}

export async function checkAuthentication(
  request: Request
): Promise<Response | null> {
  const { pathname } = new URL(request.url)
  if (isFileUrlPath(pathname)) {
    return null
  }

  try {
    const token = await getToken({ req: request })

    if (!token) {
      logger.debug('No authentication token found, redirecting to login', {
        path: pathname,
        method: request.method,
      })
      return redirect('/auth/login')
    }

    // Signed in, with a sign-in for an agent waiting: continue it. The
    // endpoint clears the cookie, so this happens once.
    if (resumesAgentSignIn(request)) return redirect(RESUME_PATH)

    return null
  } catch (error) {
    logger.error('Authentication check failed', error as Error, {
      path: pathname,
      method: request.method,
    })
    return redirect('/auth/login')
  }
}
