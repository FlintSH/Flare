import { z } from 'zod'

import { securityRoutes, securityWrite } from '@/lib/auth/security/http'
import { setPasskeyRequired } from '@/lib/auth/security/required-passkeys'
import { routes } from '@/lib/http/route'

const api = routes('/api/auth/security/passkeys/require', securityRoutes)

export const POST = api(async (request) => {
  const { session, body } = await securityWrite(
    request,
    z.object({ required: z.boolean() })
  )
  return setPasskeyRequired(session, body.required)
})
