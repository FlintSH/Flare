import { auditRequest } from '@/lib/audit'
import { handleAuthRequest } from '@/lib/auth/handler'

// The auth handler answers its own errors, so only the request audit wraps it.
function handler(request: Request) {
  return auditRequest(request, { route: '/api/auth/[...nextauth]' }, () =>
    handleAuthRequest(request)
  )
}

// Password and passkey authorizers own durable authentication limits. The auth
// handler also serves session maintenance and sign-out here; counting those as
// login attempts can lock a user out halfway through securing their account.
export { handler as GET, handler as POST }
