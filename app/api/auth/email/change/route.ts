import { z } from 'zod'

import { assertFreshIdentity } from '@/lib/auth/security/service'
import { securityLimit } from '@/lib/auth/security/shared'
import { prisma } from '@/lib/database/prisma'
import {
  assertEmailChangesEnabled,
  requestEmailChange,
} from '@/lib/email/account'
import { currentAddressMustVerify } from '@/lib/email/eligibility'
import { emailRoutes, emailSession } from '@/lib/email/http'
import { limitEmailRequest } from '@/lib/email/rate-limit'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { claimEmail } from '@/lib/users/email-claim'

const api = routes('/api/auth/email/change', emailRoutes)

export const POST = api(async (request) => {
  const account = await emailSession(request)
  assertEmailChangesEnabled(account.config)
  const { email, password } = await readJson(
    request,
    z.object({
      email: z.string().trim().email().max(254),
      password: z.string().max(1024).optional(),
    })
  )
  const { user, session } = account
  // Only a request that can send mail counts against the address: not one with
  // a mistyped password, nor one that requestEmailChange refuses.
  await securityLimit(`management:${user.id}`)
  await assertFreshIdentity(user, { password }, session, {
    secondFactor: false,
  })
  const sendsMail =
    email !== user.email &&
    !currentAddressMustVerify(user, account.config) &&
    (await prisma.$transaction((tx) => claimEmail(tx, email, user.id)))
  await limitEmailRequest(request, sendsMail ? email : undefined)
  return { message: await requestEmailChange(account, email, password) }
})
