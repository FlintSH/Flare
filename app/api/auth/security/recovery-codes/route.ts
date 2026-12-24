import {
  proofSchema,
  securityRoutes,
  securityWrite,
} from '@/lib/auth/security/http'
import { changeTotp } from '@/lib/auth/security/service'
import { routes } from '@/lib/http/route'

const api = routes('/api/auth/security/recovery-codes', securityRoutes)

export const POST = api(async (request) => {
  const { session, body } = await securityWrite(request, proofSchema)
  return changeTotp(session, body, false)
})
