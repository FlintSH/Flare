import type { RegistrationResponseJSON } from '@simplewebauthn/server'

import {
  challengeResponseSchema,
  securityRoutes,
  securityWrite,
} from '@/lib/auth/security/http'
import { registerPasskey } from '@/lib/auth/security/passkeys'
import { HttpError } from '@/lib/http/errors'
import { prismaAnswers } from '@/lib/http/prisma'
import { routes } from '@/lib/http/route'

const api = routes('/api/auth/security/passkeys/verify', {
  ...securityRoutes,
  translate: prismaAnswers({
    P2002: new HttpError(409, 'This passkey is already registered.'),
  }),
})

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
