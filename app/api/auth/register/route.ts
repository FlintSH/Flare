import { z } from 'zod'

import { recordAudit } from '@/lib/audit'
import { getConfig, readConfig } from '@/lib/config'
import { lockRoleChanges } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { requiresEmailVerification } from '@/lib/email/policy'
import { limitEmailRequest } from '@/lib/email/rate-limit'
import { HttpError } from '@/lib/http/errors'
import { parseInput, readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { InviteError, redeemInvite } from '@/lib/invites/service'
import { authLimiter, rateLimit } from '@/lib/security/rate-limit'
import { isSetupComplete } from '@/lib/setup/status'
import {
  accountEmailSchema,
  accountNameSchema,
  accountPasswordSchema,
} from '@/lib/users/account-policy'
import { createAccount, verifiesNewAccounts } from '@/lib/users/create-account'
import { hashAccountPassword } from '@/lib/users/credentials'

const registerSchema = z.object({
  email: accountEmailSchema,
  password: accountPasswordSchema,
  name: accountNameSchema,
  invite: z.string().max(200).optional(),
})

const api = routes('/api/auth/register', {
  translate: (error) =>
    error instanceof InviteError
      ? new HttpError(400, error.message, {
          body: { code: `invite_${error.reason}` },
        })
      : undefined,
  failure: { message: 'Internal server error' },
})

export const POST = api(async (request) => {
  const limited = await rateLimit(request, authLimiter)
  if (limited) return limited

  const [config, setupComplete] = await Promise.all([
    getConfig(),
    isSetupComplete(),
  ])
  // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- the settings are read before the body, so a settings failure answers before a 413
  const json = await readJson(request).catch((error: unknown) => {
    // Unreadable JSON is answered after the registration check below.
    if (error instanceof HttpError && error.status === 413) throw error
    return null
  })
  const invite =
    json && typeof json === 'object' && 'invite' in json
      ? json.invite
      : undefined
  // Until setup has created the first administrator, registration is closed,
  // invites included, and createAccount refuses any other first account. An
  // invite is the only way to create an account while registration is closed.
  if (
    !setupComplete ||
    (!config.settings.general.registrations.enabled && invite === undefined)
  ) {
    return new Response(null, { status: 404 })
  }
  if (!json || typeof json !== 'object' || Array.isArray(json))
    throw new HttpError(400, 'Provide a JSON object')
  const body = parseInput(registerSchema, json)
  const emailConfig = await getEmailConfig()
  if (verifiesNewAccounts(emailConfig))
    await limitEmailRequest(request, emailConfig, body.email)

  const hashedPassword = await hashAccountPassword(body.password)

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
      { verifyWith: emailConfig }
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
