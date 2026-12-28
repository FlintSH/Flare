import { z } from 'zod'

import { recordAudit } from '@/lib/audit'
import { getConfig, readConfig } from '@/lib/config'
import { lockRoleChanges } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { requiresEmailVerification } from '@/lib/email/policy'
import { limitEmailRequest } from '@/lib/email/rate-limit'
import { HttpError } from '@/lib/http/errors'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { InviteError, inspectInvite, redeemInvite } from '@/lib/invites/service'
import { hashPassword } from '@/lib/security/password-hash'
import { authLimiter, rateLimit } from '@/lib/security/rate-limit'
import { isSetupComplete } from '@/lib/setup/status'
import {
  accountEmailSchema,
  accountNameSchema,
  accountPasswordSchema,
} from '@/lib/users/account-policy'
import { createAccount, verifiesNewAccounts } from '@/lib/users/create-account'
import { claimEmail } from '@/lib/users/email-claim'

const registerSchema = z.object({
  email: accountEmailSchema.max(254),
  password: accountPasswordSchema,
  // Mail to the address, which nobody has confirmed yet, greets it by name.
  name: accountNameSchema
    .max(100, 'Username must be at most 100 characters')
    .refine(
      (name) => !/[\p{Cc}\p{Cs}\p{Zl}\p{Zp}]/u.test(name),
      'Username must not contain line breaks or control characters'
    ),
  invite: z.string().max(200).optional(),
})

const api = routes('/api/auth/register', {
  translate: (error) =>
    error instanceof InviteError
      ? new HttpError(400, error.message, {
          body: { code: `invite_${error.reason}` },
        })
      : undefined,
})

export const POST = api(async (request) => {
  await rateLimit(request, authLimiter)

  const body = await readJson(request, registerSchema)
  const [config, setupComplete] = await Promise.all([
    getConfig(),
    isSetupComplete(),
  ])
  // Until setup has created the first administrator, registration is closed,
  // invites included, and createAccount refuses any other first account. An
  // invite is the only way to create an account while registration is closed.
  if (
    !setupComplete ||
    (!config.settings.general.registrations.enabled &&
      body.invite === undefined)
  ) {
    return new Response(null, { status: 404 })
  }
  const emailConfig = await getEmailConfig()
  if (verifiesNewAccounts(emailConfig)) {
    // Only a sign-up that can send mail counts against the address. Otherwise
    // anyone could use up the reset links of an account by its address.
    const sendsMail =
      (body.invite === undefined ||
        (await inspectInvite(body.invite)).status === 'active') &&
      (await prisma.$transaction((tx) => claimEmail(tx, body.email)))
    await limitEmailRequest(request, sendsMail ? body.email : undefined)
  }

  const hashedPassword = await hashPassword(body.password)

  const outcome = await prisma.$transaction(async (tx) => {
    await lockRoleChanges(tx)
    // Recheck under the settings/role lock in case an administrator closed
    // public registrations while this request was hashing its password.
    if (
      body.invite === undefined &&
      !(await readConfig(tx)).settings.general.registrations.enabled
    ) {
      return null
    }
    // Redeemed in the same transaction: a rejected sign-up never spends a use.
    const redeemed =
      body.invite === undefined ? null : await redeemInvite(tx, body.invite)
    const created = await createAccount(
      tx,
      {
        email: body.email,
        name: body.name,
        password: hashedPassword,
        roleIds: redeemed?.roleIds,
        inviteId: redeemed?.id,
      },
      emailConfig
    )
    if (!created) throw new HttpError(400, 'User already exists')
    return { user: created, redeemed }
  })
  if (!outcome) return new Response(null, { status: 404 })
  const { user, redeemed } = outcome
  if (redeemed)
    await recordAudit({
      action: 'invite.redeem',
      category: 'invites',
      targetType: 'invite',
      targetId: redeemed.id,
      targetName: redeemed.note || null,
      details: {
        accountId: user.id,
        accountName: user.name,
        roleIds: redeemed.roleIds,
      },
    })

  return {
    user: {
      id: user.id,
      name: user.name,
      email: user.email,
    },
    nextAction: requiresEmailVerification(user, emailConfig)
      ? 'verify_email'
      : 'sign_in',
  }
})
