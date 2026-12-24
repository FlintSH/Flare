import {
  proofSchema,
  securityRoutes,
  securityWrite,
} from '@/lib/auth/security/http'
import { setupTotp } from '@/lib/auth/security/service'
import { routes } from '@/lib/http/route'

const api = routes('/api/auth/security/totp/setup', securityRoutes)

export const POST = api(async (request) => {
  const { session, body } = await securityWrite(request, proofSchema)
  return setupTotp(session, body)
})
