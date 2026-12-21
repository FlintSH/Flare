import { auditRequest } from '@/lib/audit'
import { handleAuthRequest } from '@/lib/auth/handler'

type RouteContext = {
  params?: Promise<{ nextauth?: string[] }> | { nextauth?: string[] }
}

// The auth handler answers its own errors, so only the request audit wraps it.
async function handler(request: Request, context?: RouteContext) {
  const resolved = context?.params ? await context.params : undefined
  return auditRequest(request, { route: '/api/auth/[...nextauth]' }, () =>
    handleAuthRequest(request, resolved?.nextauth)
  )
}

// Password and passkey authorizers own durable authentication limits. The auth
// handler also serves session maintenance and sign-out here; counting those as
// login attempts can lock a user out halfway through securing their account.
export { handler as GET, handler as POST }
