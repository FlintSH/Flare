import type { AuthenticationResponseJSON } from '@simplewebauthn/server'

import { auditContext } from '@/lib/audit/context'
import { getConfig } from '@/lib/config'
import { scopeOidcSubject } from '@/lib/config/oidc'
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { clientIp } from '@/lib/security/client-ip'
import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
} from '@/lib/security/password-hash'

import type { AuthJWT } from './jwt'
import {
  type OidcProfile,
  type OidcResolveResult,
  resolveOidcUser,
} from './oidc-resolve-user'
import {
  authenticatePasskey,
  readPasskeyChallengeCookie,
} from './security/passkeys'
import { SECURITY_CODE_MAX_LENGTH } from './security/policy'
import { authenticatePasskeyRecovery } from './security/required-passkeys'
import { consumeSecondFactor } from './security/service'
import {
  SecurityError,
  lockSecurityUser,
  securityLimit,
} from './security/shared'
import { type Session, getServerSession, sessionFor } from './server'
import {
  createBrowserSession,
  loginMetadata,
  recordFailedLogin,
} from './sessions'
import { type OidcError, SignInError, oidcErrorPath } from './sign-in'

export { getServerSession }

/** The account a sign-in proved, at the session version it was proved for. */
interface SignedInUser {
  id: string
  sessionVersion: number
  /** The second factor was a recovery code. */
  usedRecoveryCode?: boolean
}

type Authorize = (
  credentials: Record<string, string | undefined>,
  headers: Headers
) => Promise<SignedInUser | null>

const oidcErrorParams = {
  no_email: 'OidcNoEmail',
  account_exists: 'OidcAccountExists',
  not_provisioned: 'OidcNotProvisioned',
  email_unverified: 'OidcEmailUnverified',
} satisfies Record<
  Extract<OidcResolveResult, { ok: false }>['reason'],
  OidcError
>

function reports(error: unknown, ...codes: SignInError[]) {
  return error instanceof Error && (codes as string[]).includes(error.message)
}

function passkeyAttemptId(response?: string) {
  if (!response || response.length > 65536) return undefined
  try {
    const id = JSON.parse(response).id
    return typeof id === 'string' && id.length <= 2048 ? id : undefined
  } catch {
    return undefined
  }
}

async function trackLoginAttempt<T>(
  method: string,
  headers: Headers,
  identity: { email?: string; passkeyId?: string },
  authorize: () => Promise<T>
) {
  try {
    const result = await authorize()
    if (!result)
      await recordFailedLogin(method, loginMetadata(headers), identity)
    return result
  } catch (error) {
    // Asking for the second step is not a failed sign-in. Do not amplify rate-limited traffic into unlimited history writes.
    if (
      !reports(
        error,
        SignInError.TwoFactorRequired,
        SignInError.TooManyAttempts
      )
    ) {
      await recordFailedLogin(method, loginMetadata(headers), identity)
    }
    throw error
  }
}

const authorizePassword: Authorize = async (credentials, headers) => {
  if (!credentials.email || !credentials.password) {
    return null
  }

  if (
    credentials.email.length > 320 ||
    credentials.password.length > 256 ||
    (credentials.code?.length || 0) > SECURITY_CODE_MAX_LENGTH
  )
    return null
  return trackLoginAttempt(
    'credentials',
    headers,
    { email: credentials.email },
    async () => {
      try {
        const ip = clientIp(headers) ?? 'unknown'
        await securityLimit(`password-ip:${ip}`, 100)
        await securityLimit(
          `password-account:${credentials.email!.trim().toLowerCase()}`,
          30
        )
        const user = await prisma.user.findUnique({
          where: { email: credentials.email },
          select: {
            id: true,
            email: true,
            password: true,
            sessionVersion: true,
          },
        })
        if (
          !user?.password ||
          !(await verifyPassword(credentials.password!, user.password))
        )
          return null
        let verifiedHash = user.password
        const authenticated = await prisma.$transaction(async (tx) => {
          const fresh = await lockSecurityUser(tx, user.id)
          if (
            fresh.email !== user.email ||
            fresh.sessionVersion !== user.sessionVersion
          )
            return null
          // A concurrent sign-in may have upgraded the stored hash since
          // it was read. The password still counts if it matches the
          // hash stored now; a changed password no longer matches.
          if (fresh.password !== verifiedHash) {
            if (
              !fresh.password ||
              !(await verifyPassword(credentials.password!, fresh.password))
            )
              return null
            verifiedHash = fresh.password
          }
          if (fresh.passkeyRequired)
            throw new Error(SignInError.PasskeyRequired)
          if (fresh.totpSecret && !credentials.code)
            throw new Error(SignInError.TwoFactorRequired)
          const secondFactor = await consumeSecondFactor(
            tx,
            fresh,
            credentials.code
          )
          return {
            id: fresh.id,
            sessionVersion: fresh.sessionVersion,
            usedRecoveryCode: secondFactor === 'recovery',
          }
        })
        if (authenticated && needsPasswordRehash(verifiedHash)) {
          try {
            const upgraded = await hashPassword(credentials.password!)
            // A Prisma query runs when it is awaited, so await it inside
            // the context: returned unawaited, it would run after the
            // context ends and be audited as an anonymous password change.
            await auditContext.run(
              { ...auditContext.getStore(), prismaAuditDisabled: true },
              async () =>
                await prisma.user.updateMany({
                  where: {
                    id: authenticated.id,
                    password: verifiedHash,
                    sessionVersion: authenticated.sessionVersion,
                  },
                  data: { password: upgraded },
                })
            )
          } catch {
            // Best-effort transparent upgrade to Argon2id; login still succeeds.
          }
        }
        return authenticated
      } catch (error) {
        if (
          reports(
            error,
            SignInError.TwoFactorRequired,
            SignInError.PasskeyRequired
          )
        )
          throw error
        if (error instanceof SecurityError && error.status === 429)
          throw new Error(SignInError.TooManyAttempts)
        return null
      }
    }
  )
}

const authorizePasskey: Authorize = async (credentials, headers) => {
  if (
    !credentials.challengeId ||
    !credentials.response ||
    credentials.challengeId.length > 100 ||
    credentials.response.length > 65536 ||
    (credentials.expectedUserId?.length || 0) > 128
  )
    return null
  return trackLoginAttempt(
    'passkey',
    headers,
    { passkeyId: passkeyAttemptId(credentials.response) },
    async () => {
      try {
        const ip = clientIp(headers) ?? 'unknown'
        await securityLimit(`passkey-login:${ip}`, 100)
        const binding = readPasskeyChallengeCookie(headers.get('cookie'))
        const user = await authenticatePasskey(
          credentials.challengeId!,
          JSON.parse(credentials.response!) as AuthenticationResponseJSON,
          binding,
          credentials.expectedUserId
        )
        return { id: user.id, sessionVersion: user.sessionVersion }
      } catch (error) {
        if (error instanceof SecurityError && error.status === 429)
          throw new Error(SignInError.TooManyAttempts)
        return null
      }
    }
  )
}

const authorizePasskeyRecovery: Authorize = async (credentials, headers) => {
  if (
    !credentials.email ||
    !credentials.code ||
    credentials.email.length > 320 ||
    credentials.code.length > SECURITY_CODE_MAX_LENGTH
  )
    return null
  return trackLoginAttempt(
    'passkey-recovery',
    headers,
    { email: credentials.email.trim() },
    async () => {
      try {
        const ip = clientIp(headers) ?? 'unknown'
        await securityLimit(`passkey-recovery-ip:${ip}`, 100)
        await securityLimit(
          `passkey-recovery-account:${credentials.email!.trim().toLowerCase()}`,
          30
        )
        const user = await authenticatePasskeyRecovery(
          credentials.email!.trim(),
          credentials.code!
        )
        if (!user) return null
        return { id: user.id, sessionVersion: user.sessionVersion }
      } catch (error) {
        if (error instanceof SecurityError && error.status === 429)
          throw new Error(SignInError.TooManyAttempts)
        return null
      }
    }
  )
}

/** The sign-ins that post what the person entered to `/api/auth/callback/<id>`. */
export const credentialSignIns = [
  { id: 'credentials', name: 'credentials', authorize: authorizePassword },
  { id: 'passkey', name: 'Passkey', authorize: authorizePasskey },
  {
    id: 'passkey-recovery',
    name: 'Passkey recovery',
    authorize: authorizePasskeyRecovery,
  },
]

/** The account an SSO profile signs in to, or the page that says why it can't. */
export async function resolveSsoSignIn(
  profile: OidcProfile,
  headers: Headers
): Promise<{ user: SignedInUser } | { refusal: string }> {
  const config = await getConfig()
  const oidcConfig = config.settings.general.oidc
  const emailConfig = await getEmailConfig()
  const result = await resolveOidcUser(
    { ...profile, sub: scopeOidcSubject(oidcConfig.issuer, profile.sub) },
    {
      autoProvision: oidcConfig.autoProvision,
      requireEmailVerified: oidcConfig.requireEmailVerified,
      trustEmail: emailConfig.enabled && emailConfig.verification.trustOidc,
      emailEnabled: emailConfig.enabled,
    }
  )

  if (!result.ok) {
    await recordFailedLogin('oidc', loginMetadata(headers), {
      email: profile.email || undefined,
    })
    return { refusal: oidcErrorPath(oidcErrorParams[result.reason]) }
  }

  const security = await prisma.user.findUnique({
    where: { id: result.user.id },
    select: { totpSecret: true, passkeyRequired: true },
  })
  if (security?.passkeyRequired || security?.totpSecret) {
    await recordFailedLogin('oidc', loginMetadata(headers), {
      userId: result.user.id,
    })
    return {
      refusal: oidcErrorPath(
        security.passkeyRequired
          ? 'OidcPasskeyRequired'
          : 'OidcTwoFactorRequired',
        true
      ),
    }
  }
  return { user: result.user }
}

/** Starts a browser session for a proved sign-in and returns its token. */
export async function startSession(
  user: SignedInUser,
  provider: string,
  headers: Headers
): Promise<AuthJWT> {
  const authMethod =
    provider === 'credentials' && user.usedRecoveryCode ? 'recovery' : provider
  const { id: sessionId } = await createBrowserSession(
    user.id,
    user.sessionVersion,
    authMethod,
    loginMetadata(headers)
  )
  const token: AuthJWT = {
    id: user.id,
    sessionVersion: user.sessionVersion,
    sessionId,
    authTime: Date.now(),
    authMethod,
  }
  if (!(await sessionFor(token)))
    throw new SecurityError('Sign in again to continue.', 401)
  return token
}

/** Normal application access; email management uses the restricted session directly. */
export async function getAccessSession(
  request?: Request
): Promise<Session | null> {
  const session = await getServerSession(request)
  return session?.user?.emailAccessRequired ? null : session
}
