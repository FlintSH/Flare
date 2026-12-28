import { Prisma, User } from '@prisma/client'

import type { Session } from '@/lib/auth/server'
import { prisma } from '@/lib/database/prisma'
import { revokeAccountConnections } from '@/lib/oauth/connections'
import { newLinkToken } from '@/lib/security/link-token'
import { verifyPassword } from '@/lib/security/password-hash'

import {
  createTotp,
  decryptTotp,
  encryptTotp,
  isRecoveryCodeInput,
  newRecoveryCodes,
  recoveryHash,
  totpCounter,
} from './crypto'
import {
  RECENT_PROOF_MINUTES,
  RECENT_PROOF_WINDOW,
  SECURITY_CHALLENGE_MINUTES,
} from './policy'
import { SecurityError, lockSecurityUser } from './shared'

export type SecurityProof = { password?: string; code?: string }

// Memoizes a verified password proof on the request's Session object so routes
// that check identity before rate limiting don't run bcrypt a second time inside
// the service for the same unmodified user and password.
const verifiedPasswordProofs = new WeakMap<
  Session,
  {
    userId: string
    sessionVersion: number
    passwordHash: string
    password: string
  }
>()

/** Whether the session signed in with `method` within the proof window; a sign-in time ahead of the clock never counts. */
export function recentAuthentication(session: Session, method: string) {
  const age = Date.now() - (session.user.authTime || 0)
  return (
    session.user.authMethod === method &&
    age >= 0 &&
    age < RECENT_PROOF_MINUTES * 60_000
  )
}

export function assertSessionVersion(user: User, session: Session) {
  if (user.sessionVersion !== session.user.sessionVersion)
    throw new SecurityError('Account security changed. Sign in again.', 401)
}

/** Call with the account row locked: both TOTP and recovery redemption are atomic. */
export async function consumeSecondFactor(
  tx: Prisma.TransactionClient,
  user: User,
  code?: string
): Promise<'totp' | 'recovery' | undefined> {
  if (!user.totpSecret) return
  const normalized = code?.trim() || ''
  if (isRecoveryCodeInput(normalized)) {
    const removed = await tx.recoveryCode.deleteMany({
      where: { userId: user.id, hash: recoveryHash(user.id, normalized) },
    })
    if (removed.count === 1) return 'recovery'
    throw new SecurityError('Invalid or already used authentication code.')
  }
  const counter = totpCounter(decryptTotp(user.totpSecret), normalized)
  if (
    counter !== null &&
    (user.totpLastCounter === null || counter > user.totpLastCounter)
  ) {
    await tx.user.update({
      where: { id: user.id },
      data: { totpLastCounter: counter },
    })
    return 'totp'
  }
  throw new SecurityError('Invalid or already used authentication code.')
}

/** Policy-changing actions never fall back to password, TOTP, or ordinary SSO. */
export function assertRecentPasskeyProof(
  user: User,
  session: Session,
  allowRecovery = true
) {
  assertSessionVersion(user, session)
  if (
    recentAuthentication(session, 'passkey') ||
    (allowRecovery && recentAuthentication(session, 'passkey-recovery'))
  )
    return
  throw new SecurityError(
    allowRecovery
      ? `Sign in again with a passkey or a passkey recovery code, then retry within ${RECENT_PROOF_WINDOW}.`
      : `Sign in again with a passkey, then retry within ${RECENT_PROOF_WINDOW}.`
  )
}

/**
 * Proves that the person changing an account is its owner, now. An account
 * that requires passkeys proves it with a recent passkey or passkey recovery
 * code sign-in; any other with its password, or with a recent SSO sign-in when
 * it has no password.
 *
 * Security changes also ask for the `secondFactor`: the authenticator code
 * when the account has one, used up in `tx` with the account row locked. For
 * them, a recent passkey or recovery-code sign-in, which proved as much,
 * stands in for the password and code. Email changes ask for neither.
 */
export async function assertFreshIdentity(
  user: User,
  proof: SecurityProof,
  session: Session,
  options:
    | { secondFactor: true; tx: Prisma.TransactionClient }
    | { secondFactor: false }
) {
  if (user.passkeyRequired) {
    assertRecentPasskeyProof(user, session)
    return
  }
  assertSessionVersion(user, session)
  if (
    options.secondFactor &&
    (recentAuthentication(session, 'passkey') ||
      recentAuthentication(session, 'recovery'))
  )
    return
  if (user.password) {
    if (!proof.password)
      throw new SecurityError('Confirm your current password to continue.')
    const cached = verifiedPasswordProofs.get(session)
    const alreadyVerified =
      cached !== undefined &&
      cached.userId === user.id &&
      cached.sessionVersion === user.sessionVersion &&
      cached.passwordHash === user.password &&
      cached.password === proof.password
    if (!alreadyVerified) {
      if (!(await verifyPassword(proof.password, user.password)))
        throw new SecurityError('Confirm your current password to continue.')
      verifiedPasswordProofs.set(session, {
        userId: user.id,
        sessionVersion: user.sessionVersion,
        passwordHash: user.password,
        password: proof.password,
      })
    }
    if (options.secondFactor)
      await consumeSecondFactor(options.tx, user, proof.code)
    return
  }
  if (!user.oidcSubject || !recentAuthentication(session, 'oidc'))
    throw new SecurityError(
      options.secondFactor
        ? `Sign in again with SSO or a passkey, then retry within ${RECENT_PROOF_WINDOW}.`
        : `Sign in again with SSO, then try again within ${RECENT_PROOF_WINDOW}.`
    )
}

export async function issueChallenge(
  tx: Prisma.TransactionClient,
  data: {
    userId?: string
    purpose: string
    challenge: string
    sessionVersion?: number
    payload?: Prisma.InputJsonValue
  }
) {
  await tx.authChallenge.deleteMany({
    where: { expiresAt: { lte: new Date() } },
  })
  if (data.userId)
    await tx.authChallenge.deleteMany({
      where: { userId: data.userId, purpose: data.purpose },
    })
  return tx.authChallenge.create({
    data: {
      ...data,
      id: newLinkToken(),
      expiresAt: new Date(Date.now() + SECURITY_CHALLENGE_MINUTES * 60_000),
    },
  })
}

export async function consumeChallenge(
  tx: Prisma.TransactionClient,
  id: string,
  purpose: string
) {
  // The delete is the claim: concurrent requests can both read a challenge,
  // but only one delete removes it.
  const challenges = await tx.authChallenge.findMany({
    where: { id, purpose, expiresAt: { gt: new Date() } },
    take: 1,
  })
  const challenge = challenges[0]
  if (
    !challenge ||
    (
      await tx.authChallenge.deleteMany({
        where: { id, purpose, expiresAt: { gt: new Date() } },
      })
    ).count !== 1
  )
    throw new SecurityError(
      'This security challenge expired or was already used. Start again.'
    )
  return challenge
}

/**
 * Signing an account out everywhere, for the caller's update of its row:
 * deletes its pending security challenges, ends every agent it signed in and
 * returns the change that moves its session version on, which ends every
 * browser session once saved. Every sign-out everywhere and every change to
 * how the account signs in comes through here. Named API tokens keep working.
 */
export async function sessionRevocation(
  tx: Prisma.TransactionClient,
  userId: string
): Promise<Prisma.UserUpdateInput> {
  await tx.authChallenge.deleteMany({ where: { userId } })
  await revokeAccountConnections(tx, userId, 'sessions-revoked')
  return { sessionVersion: { increment: 1 } }
}

/**
 * Signs an account out everywhere, in an update of its own. Revoking sessions
 * does only this; `changeCredentials` in `lib/users` saves the same change
 * with new credentials.
 */
export async function revokeSecuritySessions(
  tx: Prisma.TransactionClient,
  userId: string
) {
  await tx.user.update({
    where: { id: userId },
    data: await sessionRevocation(tx, userId),
  })
}

async function replaceRecoveryCodes(
  tx: Prisma.TransactionClient,
  userId: string
) {
  const codes = newRecoveryCodes()
  await tx.recoveryCode.deleteMany({ where: { userId } })
  await tx.recoveryCode.createMany({
    data: codes.map((code) => ({ userId, hash: recoveryHash(userId, code) })),
  })
  return codes
}

export async function setupTotp(session: Session, proof: SecurityProof) {
  return prisma.$transaction(async (tx) => {
    const user = await lockSecurityUser(tx, session.user.id)
    await assertFreshIdentity(user, proof, session, {
      secondFactor: true,
      tx,
    })
    if (!user.password)
      throw new SecurityError(
        'Authenticator setup requires an existing local password. Manage SSO authentication with your identity provider.'
      )
    if (user.totpSecret)
      throw new SecurityError('Two-factor authentication is already enabled.')
    const totp = createTotp(undefined, user.email || user.id)
    const challenge = await issueChallenge(tx, {
      userId: user.id,
      purpose: 'totp_setup',
      challenge: '',
      sessionVersion: user.sessionVersion,
      payload: { secret: encryptTotp(totp.secret.base32) },
    })
    return {
      secret: totp.secret.base32,
      uri: totp.toString(),
      challengeId: challenge.id,
    }
  })
}

export async function enableTotp(
  session: Session,
  code: string,
  challengeId: string
) {
  return prisma.$transaction(async (tx) => {
    const user = await lockSecurityUser(tx, session.user.id)
    assertSessionVersion(user, session)
    const pending = await tx.authChallenge.findFirst({
      where: {
        id: challengeId,
        userId: user.id,
        purpose: 'totp_setup',
        expiresAt: { gt: new Date() },
      },
    })
    if (
      !pending ||
      pending.sessionVersion !== user.sessionVersion ||
      user.totpSecret
    )
      throw new SecurityError('Authenticator setup expired. Start again.')
    const secret = (pending.payload as { secret: string }).secret
    const counter = totpCounter(decryptTotp(secret), code)
    if (counter === null)
      throw new SecurityError(
        'Invalid authentication code. Check your device clock and try again.'
      )
    await consumeChallenge(tx, pending.id, 'totp_setup')
    await tx.user.update({
      where: { id: user.id },
      data: { totpSecret: secret, totpLastCounter: counter },
    })
    const recoveryCodes = await replaceRecoveryCodes(tx, user.id)
    await revokeSecuritySessions(tx, user.id)
    return { recoveryCodes, signInAgain: true }
  })
}

export async function changeTotp(
  session: Session,
  proof: SecurityProof,
  disable: boolean
) {
  return prisma.$transaction(async (tx) => {
    const user = await lockSecurityUser(tx, session.user.id)
    await assertFreshIdentity(user, proof, session, {
      secondFactor: true,
      tx,
    })
    if (!user.totpSecret)
      throw new SecurityError('Two-factor authentication is not enabled.')
    let recoveryCodes: string[] | undefined
    if (disable) {
      await tx.user.update({
        where: { id: user.id },
        data: { totpSecret: null, totpLastCounter: null },
      })
      await tx.recoveryCode.deleteMany({ where: { userId: user.id } })
    } else recoveryCodes = await replaceRecoveryCodes(tx, user.id)
    await revokeSecuritySessions(tx, user.id)
    return { ...(recoveryCodes ? { recoveryCodes } : {}), signInAgain: true }
  })
}
