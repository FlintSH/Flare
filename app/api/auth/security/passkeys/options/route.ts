import {
  passkeyName,
  proofSchema,
  securityRoutes,
  securityWrite,
} from '@/lib/auth/security/http'
import { registrationOptions } from '@/lib/auth/security/passkeys'
import { routes } from '@/lib/http/route'

const api = routes('/api/auth/security/passkeys/options', securityRoutes)

export const POST = api(async (request) => {
  const { session, body } = await securityWrite(
    request,
    proofSchema.extend({ name: passkeyName })
  )
  return registrationOptions(session, body, body.name)
})
