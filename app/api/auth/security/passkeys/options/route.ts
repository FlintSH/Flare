import {
  SECURITY_BODY_LIMIT,
  passkeyName,
  proofSchema,
  securityRoutes,
  securitySession,
} from '@/lib/auth/security/http'
import { registrationOptions } from '@/lib/auth/security/passkeys'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'

const api = routes('/api/auth/security/passkeys/options', securityRoutes)

export const POST = api(async (request) => {
  const { session } = await securitySession(request)
  // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- the session check must pass before the body is read
  const data = await readJson(
    request,
    proofSchema.extend({ name: passkeyName }),
    { limit: SECURITY_BODY_LIMIT }
  )
  return registrationOptions(session, data, data.name)
})
