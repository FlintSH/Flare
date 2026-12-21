import { getToken } from '@/lib/auth/jwt'
import { loggers } from '@/lib/logger'
import { RESUME_PATH } from '@/lib/oauth/constants'

import { resumesAgentSignIn } from './agent-sign-in'
import { isFileUrlPath } from './constants'

const logger = loggers.middleware

function redirect(target: string, requestUrl: string): Response {
  return new Response(null, {
    status: 307,
    headers: { Location: new URL(target, requestUrl).toString() },
  })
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
      return redirect('/auth/login', request.url)
    }

    // Signed in, with a sign-in for an agent waiting: continue it. The
    // endpoint clears the cookie, so this happens once.
    if (resumesAgentSignIn(request)) return redirect(RESUME_PATH, request.url)

    return null
  } catch (error) {
    logger.error('Authentication check failed', error as Error, {
      path: pathname,
      method: request.method,
    })
    return redirect('/auth/login', request.url)
  }
}
