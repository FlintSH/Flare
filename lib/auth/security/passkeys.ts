import type {
  AuthenticationResponseJSON,
  AuthenticatorTransport,
  RegistrationResponseJSON,
} from '@simplewebauthn/server'

import type { Session } from '@/lib/auth/server'
import { lockSettingsShared } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { parseCookieHeader } from '@/lib/runtime/request-scope'
import { newLinkToken } from '@/lib/security/link-token'

import { securityHash, webauthnUserId } from './crypto'
import { hasFallbackSignIn } from './fallback'
import { MAX_PASSKEYS, SECURITY_CHALLENGE_MINUTES } from './policy'
import {
  type SecurityProof,
  assertFreshIdentity,
  assertSessionVersion,
  consumeChallenge,
  issueChallenge,
  revokeSecuritySessions,
} from './service'
import { SecurityError, lockSecurityUser, relyingParty } from './shared'

/** Over HTTPS the challenge cookie is secure and host-only. */
function challengeCookie() {
  const secure = relyingParty().origin.startsWith('https:')
  return {
    secure,
    name: secure ? '__Host-flare-passkey-challenge' : 'flare-passkey-challenge',
  }
}

/**
 * The cookie that binds a passkey sign-in to the browser that asked for its
 * challenge. It lasts as long as the challenge.
 */
export function passkeyChallengeCookie(binding: string) {
  const { name, secure } = challengeCookie()
  return {
    name,
    value: binding,
    httpOnly: true,
    sameSite: 'strict' as const,
    secure,
    path: '/',
    maxAge: SECURITY_CHALLENGE_MINUTES * 60,
  }
}

/** The binding a request's `Cookie` header carries, or '' without one. */
export function readPasskeyChallengeCookie(cookies: string | null) {
  const { name } = challengeCookie()
  return parseCookieHeader(cookies ?? null).get(name) ?? ''
}

export async function registrationOptions(
  session: Session,
  proof: SecurityProof,
  name: string
) {
  const rp = relyingParty()
  // Loaded before the transaction, which holds the account row.
  const { generateRegistrationOptions } = await import('@simplewebauthn/server')
  return prisma.$transaction(async (tx) => {
    const user = await lockSecurityUser(tx, session.user.id)
    await assertFreshIdentity(user, proof, session, {
      secondFactor: true,
      tx,
    })
    const passkeys = await tx.passkey.findMany({ where: { userId: user.id } })
    if (passkeys.length >= MAX_PASSKEYS)
      throw new SecurityError(
        `You can save up to ${MAX_PASSKEYS} passkeys. Remove one before adding another.`
      )
    const options = await generateRegistrationOptions({
      rpName: rp.rpName,
      rpID: rp.rpID,
      userID: webauthnUserId(user.id),
      userName: user.email || user.id,
      userDisplayName: user.name || user.email || 'Flare account',
      attestationType: 'none',
      excludeCredentials: passkeys.map((key) => ({
        id: key.id,
        transports: key.transports as AuthenticatorTransport[],
      })),
      authenticatorSelection: {
        residentKey: 'required',
        userVerification: 'required',
      },
    })
    const challenge = await issueChallenge(tx, {
      userId: user.id,
      purpose: 'passkey_registration',
      challenge: options.challenge,
      sessionVersion: user.sessionVersion,
      payload: { name },
    })
    return { options, challengeId: challenge.id }
  })
}

export async function registerPasskey(
  session: Session,
  challengeId: string,
  response: RegistrationResponseJSON
) {
  const rp = relyingParty()
  const { verifyRegistrationResponse } = await import('@simplewebauthn/server')
  // Claim and burn the challenge in its own transaction once ownership and
  // session version match, so a failed WebAuthn check cannot resurrect it,
  // while another user's probe rolls back without burning the owner's challenge.
  const challenge = await prisma.$transaction(async (tx) => {
    const user = await lockSecurityUser(tx, session.user.id)
    assertSessionVersion(user, session)
    const claimed = await consumeChallenge(
      tx,
      challengeId,
      'passkey_registration'
    )
    if (
      claimed.userId !== user.id ||
      claimed.sessionVersion !== user.sessionVersion
    )
      throw new SecurityError('Account security changed. Start again.')
    if (
      (await tx.passkey.count({ where: { userId: user.id } })) >= MAX_PASSKEYS
    )
      throw new SecurityError(`You can save up to ${MAX_PASSKEYS} passkeys.`)
    return claimed
  })
  // The library throws for a response that fails its checks, such as one
  // from another origin or without user verification.
  const verification = await verifyRegistrationResponse({
    response,
    expectedChallenge: challenge.challenge,
    expectedOrigin: rp.origin,
    expectedRPID: rp.rpID,
    requireUserVerification: true,
  }).catch(() => {
    throw new SecurityError(
      'Unable to complete this security request. Please try again.'
    )
  })
  if (!verification.verified)
    throw new SecurityError('Unable to verify this passkey.')
  const credential = verification.registrationInfo.credential
  return prisma.$transaction(async (tx) => {
    const user = await lockSecurityUser(tx, session.user.id)
    assertSessionVersion(user, session)
    if (challenge.sessionVersion !== user.sessionVersion)
      throw new SecurityError('Account security changed. Start again.')
    if (
      (await tx.passkey.count({ where: { userId: user.id } })) >= MAX_PASSKEYS
    )
      throw new SecurityError(`You can save up to ${MAX_PASSKEYS} passkeys.`)
    await tx.passkey.create({
      data: {
        id: credential.id,
        userId: user.id,
        name: (challenge.payload as { name: string }).name,
        publicKey: credential.publicKey,
        counter: credential.counter,
        transports: credential.transports || [],
      },
    })
    await revokeSecuritySessions(tx, user.id)
    return { signInAgain: true }
  })
}

export async function authenticationOptions() {
  const rp = relyingParty()
  const { generateAuthenticationOptions } =
    await import('@simplewebauthn/server')
  const options = await generateAuthenticationOptions({
    rpID: rp.rpID,
    userVerification: 'required',
  })
  const binding = newLinkToken()
  const challenge = await prisma.$transaction((tx) =>
    issueChallenge(tx, {
      purpose: 'passkey_login',
      challenge: options.challenge,
      payload: { binding: securityHash(binding) },
    })
  )
  return { options, challengeId: challenge.id, binding }
}

export async function authenticatePasskey(
  challengeId: string,
  response: AuthenticationResponseJSON,
  binding: string,
  expectedUserId?: string
) {
  const rp = relyingParty()
  // Loaded before the transaction, which holds the account row.
  const { verifyAuthenticationResponse } =
    await import('@simplewebauthn/server')
  // Verify the initiating browser's cookie and commit challenge consumption
  // first: a wrong browser rolls back (preventing cross-browser DoS), while
  // any subsequent verification failure leaves the single-use challenge burned.
  const challenge = await prisma.$transaction(async (tx) => {
    const claimed = await consumeChallenge(tx, challengeId, 'passkey_login')
    if (
      !binding ||
      (claimed.payload as { binding: string }).binding !== securityHash(binding)
    )
      throw new SecurityError(
        'This passkey request belongs to another browser.'
      )
    return claimed
  })
  return prisma.$transaction(async (tx) => {
    const key = await tx.passkey.findUnique({ where: { id: response.id } })
    if (!key) throw new SecurityError('Unable to sign in with this passkey.')
    const user = await lockSecurityUser(tx, key.userId)
    if (expectedUserId && user.id !== expectedUserId)
      throw new SecurityError(
        'Choose a passkey for the account you are managing.'
      )
    // Re-read after locking the account to serialize deletion and counter updates.
    const fresh = await tx.passkey.findUnique({ where: { id: key.id } })
    if (!fresh) throw new SecurityError('Unable to sign in with this passkey.')
    if (
      response.response?.userHandle !==
      Buffer.from(webauthnUserId(user.id)).toString('base64url')
    )
      throw new SecurityError('Unable to sign in with this passkey.')
    const verification = await verifyAuthenticationResponse({
      response,
      expectedChallenge: challenge.challenge,
      expectedOrigin: rp.origin,
      expectedRPID: rp.rpID,
      requireUserVerification: true,
      credential: {
        id: fresh.id,
        publicKey: new Uint8Array(fresh.publicKey),
        counter: Number(fresh.counter),
        transports: fresh.transports as AuthenticatorTransport[],
      },
    }).catch(() => {
      throw new SecurityError('Unable to sign in with this passkey.')
    })
    if (!verification.verified)
      throw new SecurityError('Unable to sign in with this passkey.')
    await tx.passkey.update({
      where: { id: fresh.id },
      data: {
        counter: verification.authenticationInfo.newCounter,
        lastUsedAt: new Date(),
      },
    })
    return user
  })
}

export async function changePasskey(
  session: Session,
  id: string,
  proof: SecurityProof,
  name?: string
) {
  return prisma.$transaction(async (tx) => {
    // Removing a passkey checks OIDC settings via hasFallbackSignIn; take the
    // shared settings lock before the user row lock (lib/database/locks.ts).
    if (name === undefined) await lockSettingsShared(tx)
    const user = await lockSecurityUser(tx, session.user.id)
    await assertFreshIdentity(user, proof, session, {
      secondFactor: true,
      tx,
    })
    const key = await tx.passkey.findFirst({ where: { id, userId: user.id } })
    if (!key) throw new SecurityError('Passkey not found.', 404)
    if (name !== undefined) {
      await tx.passkey.update({ where: { id }, data: { name } })
      return { success: true }
    }
    if (
      user.passkeyRequired &&
      (await tx.passkey.count({ where: { userId: user.id } })) <= 1
    )
      throw new SecurityError(
        'Add another passkey or turn off required passkey sign-in before removing your last passkey.'
      )

    if (
      (await tx.passkey.count({ where: { userId: user.id } })) <= 1 &&
      !(await hasFallbackSignIn(tx, user))
    )
      throw new SecurityError(
        'Keep a passkey until a password or your configured SSO provider is available.'
      )
    await tx.passkey.delete({ where: { id } })
    await revokeSecuritySessions(tx, user.id)
    return { signInAgain: true }
  })
}
