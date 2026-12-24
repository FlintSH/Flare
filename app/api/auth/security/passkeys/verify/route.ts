import type { RegistrationResponseJSON } from '@simplewebauthn/server'

import {
  challengeResponseSchema,
  securityRoutes,
  securityWrite,
} from '@/lib/auth/security/http'
import { registerPasskey } from '@/lib/auth/security/passkeys'
import { routes } from '@/lib/http/route'

const api = routes('/api/auth/security/passkeys/verify', securityRoutes)

export const POST = api(async (request) => {
  const { session, body } = await securityWrite(
    request,
    challengeResponseSchema
  )
  return registerPasskey(
    session,
    body.challengeId,
    body.response as unknown as RegistrationResponseJSON
  )
})
