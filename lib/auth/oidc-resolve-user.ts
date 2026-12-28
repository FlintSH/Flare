import { lockRoleChanges } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { isSetupComplete } from '@/lib/setup/status'
import { createAccount } from '@/lib/users/create-account'

export interface OidcProfile {
  sub: string
  email?: string | null
  email_verified?: boolean | null
  name?: string | null
  picture?: string | null
}

interface OidcConfig {
  autoProvision: boolean
  requireEmailVerified: boolean
  trustEmail?: boolean
}

export type OidcResolveResult =
  | { ok: true; user: { id: string; sessionVersion: number } }
  | {
      ok: false
      reason:
        'no_email' | 'account_exists' | 'not_provisioned' | 'email_unverified'
    }

const existingSubjectSelect = {
  id: true,
  email: true,
  sessionVersion: true,
  totpSecret: true,
  passkeyRequired: true,
  emailVerified: true,
  emailVerifiedFor: true,
  emailVerificationSource: true,
} as const

export async function resolveOidcUser(
  profile: OidcProfile,
  config: OidcConfig
): Promise<OidcResolveResult> {
  const existingBySubject = await prisma.user.findUnique({
    where: { oidcSubject: profile.sub },
    select: existingSubjectSelect,
  })

  if (existingBySubject) {
    const alreadyVerifiedLocally = Boolean(
      existingBySubject.emailVerified &&
      existingBySubject.emailVerifiedFor === existingBySubject.email &&
      existingBySubject.emailVerificationSource === 'email'
    )
    if (
      config.trustEmail &&
      profile.email_verified === true &&
      profile.email === existingBySubject.email &&
      !existingBySubject.totpSecret &&
      !existingBySubject.passkeyRequired &&
      !alreadyVerifiedLocally
    ) {
      await prisma.user.update({
        where: { id: existingBySubject.id },
        data: {
          emailVerified: new Date(),
          emailVerifiedFor: existingBySubject.email,
          emailVerificationSource: 'oidc',
        },
      })
    }
    return { ok: true, user: existingBySubject }
  }

  const email = profile.email
  if (!email) {
    return { ok: false, reason: 'no_email' }
  }

  if (config.requireEmailVerified && profile.email_verified !== true) {
    return { ok: false, reason: 'email_unverified' }
  }

  const existingByEmail = await prisma.user.findUnique({
    where: { email },
    select: { id: true, sessionVersion: true, oidcSubject: true },
  })

  // This person's first sign-in in another browser created it just now.
  if (existingByEmail?.oidcSubject === profile.sub)
    return { ok: true, user: existingByEmail }

  if (existingByEmail) {
    // A verified IdP email proves neither ownership of the local account nor
    // continuity with its existing SSO identity. Linking needs a separate flow
    // that authenticates both accounts; never attach or replace a subject here.
    return { ok: false, reason: 'account_exists' }
  }

  // Setup creates the first account, so no one is provisioned before it.
  if (!config.autoProvision || !(await isSetupComplete())) {
    return { ok: false, reason: 'not_provisioned' }
  }

  const created = await prisma.$transaction(async (tx) => {
    await lockRoleChanges(tx)
    const linked = await tx.user.findUnique({
      where: { oidcSubject: profile.sub },
      select: { id: true, sessionVersion: true },
    })
    if (linked) return linked
    return createAccount(tx, {
      email,
      name: profile.name || email.split('@')[0],
      image: profile.picture,
      oidcSubject: profile.sub,
      emailVerified: profile.email_verified === true ? new Date() : undefined,
      ...(config.trustEmail && profile.email_verified === true
        ? { emailVerifiedFor: email, emailVerificationSource: 'oidc' }
        : {}),
    })
  })

  if (!created) return { ok: false, reason: 'account_exists' }

  return { ok: true, user: created }
}
