import { z } from 'zod'

import { securityRoutes, securityWrite } from '@/lib/auth/security/http'
import { isTotpCode } from '@/lib/auth/security/policy'
import { enableTotp } from '@/lib/auth/security/service'
import { routes } from '@/lib/http/route'

const api = routes('/api/auth/security/totp/enable', securityRoutes)

export const POST = api(async (request) => {
  const { session, body } = await securityWrite(
    request,
    z.object({
      code: z.string().refine(isTotpCode),
      challengeId: z.string().min(20).max(100),
    })
  )
  return enableTotp(session, body.code, body.challengeId)
})
