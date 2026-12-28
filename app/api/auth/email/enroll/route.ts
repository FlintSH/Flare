import { z } from 'zod'

import { assertFreshIdentity } from '@/lib/auth/security/service'
import { securityLimit } from '@/lib/auth/security/shared'
import { enrollEmail, requireEmailAddress } from '@/lib/email/account'
import { emailRoutes, emailSession } from '@/lib/email/http'
import { limitEmailRequest } from '@/lib/email/rate-limit'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'

const api = routes('/api/auth/email/enroll', emailRoutes)

export const POST = api(async (request) => {
  const account = await emailSession(request)
  const address = requireEmailAddress(account.user, account.config)
  const { password } = await readJson(
    request,
    z.object({ password: z.string().max(1024).optional() })
  )
  const { user, session } = account
  // A mistyped password sends no mail, so it doesn't start the resend wait.
  await securityLimit(`management:${user.id}`)
  await assertFreshIdentity(user, { password }, session, {
    secondFactor: false,
  })
  await limitEmailRequest(request, address)
  return { message: await enrollEmail(account, password) }
})
