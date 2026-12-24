import { z } from 'zod'

import { securityRoutes, securityWrite } from '@/lib/auth/security/http'
import { rotatePasskeyRecoveryCodes } from '@/lib/auth/security/required-passkeys'
import { routes } from '@/lib/http/route'

const api = routes('/api/auth/security/passkeys/recovery-codes', securityRoutes)

export const POST = api(async (request) => {
  const { session } = await securityWrite(request, z.strictObject({}))
  return rotatePasskeyRecoveryCodes(session)
})
