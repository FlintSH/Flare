import { Prisma } from '@prisma/client'
import type { AuthenticationResponseJSON } from '@simplewebauthn/server'

import { auditContext } from '@/lib/audit/context'
import { type FlareConfig, getConfig } from '@/lib/config'
import {
  isOidcProviderConfigured,
  oidcIssuer,
  scopeOidcSubject,
} from '@/lib/config/oidc'
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { getRequestHeaders } from '@/lib/runtime/request-scope'
import { clientNetwork, headerRecord } from '@/lib/security/client-ip'
import {
  hashPassword,
  needsPasswordRehash,
  verifyPassword,
} from '@/lib/security/password-hash'

import type { AuthJWT } from './jwt'
import {
  OidcProfile,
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
import {
  type Session,
  type SessionUser,
  buildSessionFromToken,
  getRequestSession,
  getServerSession,
  validateExistingToken,
} from './server'
import {
  BROWSER_SESSION_SECONDS,
  type LoginMetadata,
  createBrowserSession,
  loginMetadata,
  recordFailedLogin,
  signOutBrowserSession,
} from './sessions'
import {
  type OidcError,
  SIGN_IN_PATH,
  SignInError,
  oidcErrorPath,
} from './sign-in'

export { getRequestSession, getServerSession }
export type { Session, SessionUser }

const userSelect = {
  id: true,
  email: true,
  name: true,
  password: true,
  image: true,
  sessionVersion: true,
  passkeyRequired: true,
  emailVerified: true,
  emailVerifiedFor: true,
  emailVerificationSource: true,
  emailExempt: true,
  createdAt: true,
} as const

type UserWithSession = Prisma.UserGetPayload<{ select: typeof userSelect }>

export interface AuthUser {
  id: string
  email?: string | null
  name?: string | null
  image?: string | null
  sessionVersion?: number
  /** Server-only evidence returned by the credentials authorizer. */
  authenticationMethod?: 'recovery'
}

export interface AuthAccount {
  provider: string
  type?: string
}

export interface CredentialsProviderConfig {
  id: string
  name: string
  type: 'credentials'
  options: {
    id: string
    name: string
    credentials: Record<string, { label: string; type: string }>
    authorize: (
      credentials: Record<string, string | undefined> | undefined,
      req: { headers?: Record<string, string> }
    ) => Promise<AuthUser | null>
  }
}

export interface OidcProviderConfig {
  id: 'oidc'
  name: string
  type: 'oauth'
  wellKnown: string
  clientId: string
  clientSecret: string
  authorization: { params: { scope: string } }
  idToken: true
  checks: readonly ['pkce', 'state']
  profile: (profile: OidcRawProfile) => Promise<AuthUser>
}

export type AuthProviderConfig = CredentialsProviderConfig | OidcProviderConfig

export interface AuthOptions {
  providers: AuthProviderConfig[]
  callbacks: {
    signIn: (params: {
      user: AuthUser
      account?: AuthAccount | null
      profile?: OidcProfile
    }) => Promise<boolean | string>
    jwt: (params: {
      token: AuthJWT
      user?: AuthUser
      account?: AuthAccount | null
      trigger?: string
      session?: unknown
    }) => Promise<AuthJWT>
    session: (params: { session: Session; token: AuthJWT }) => Promise<Session>
  }
  events: {
    signOut: (params: { token?: AuthJWT | null }) => Promise<void>
  }
  pages: {
    signIn: string
    newUser: string
  }
  session: {
    strategy: 'jwt'
    maxAge: number
  }
}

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

function currentLoginMetadata(): LoginMetadata {
  const requestHeaders = getRequestHeaders()
  return requestHeaders
    ? loginMetadata(requestHeaders)
    : { ipAddress: null, userAgent: null }
}

async function trackLoginAttempt<T>(
  method: string,
  requestHeaders: Record<string, string> | undefined,
  identity: { email?: string; passkeyId?: string },
  authorize: () => Promise<T>
) {
  try {
    const result = await authorize()
    if (!result)
      await recordFailedLogin(
        method,
        loginMetadata(new Headers(requestHeaders)),
        identity
      )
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
      await recordFailedLogin(
        method,
        loginMetadata(new Headers(requestHeaders)),
        identity
      )
    }
    throw error
  }
}

function createCredentialsProvider(
  config: CredentialsProviderConfig['options']
): CredentialsProviderConfig {
  return {
    id: config.id,
    name: config.name,
    type: 'credentials',
    options: config,
  }
}

export const authOptions: AuthOptions = {
  providers: [
    createCredentialsProvider({
      id: 'credentials',
      name: 'credentials',
      credentials: {
        email: { label: 'Email', type: 'email' },
        password: { label: 'Password', type: 'password' },
        code: { label: 'Authenticator or recovery code', type: 'text' },
      },
      async authorize(credentials, req) {
        if (!credentials?.email || !credentials?.password) {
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
          req.headers,
          { email: credentials?.email },
          async () => {
            try {
              const ip = clientNetwork(headerRecord(req.headers)) ?? 'unknown'
              await securityLimit(`password-ip:${ip}`, 100)
              await securityLimit(
                `password-account:${credentials.email!.trim().toLowerCase()}`,
                30
              )
              const user = await prisma.user.findUnique({
                where: { email: credentials.email },
                select: userSelect,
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
                    !(await verifyPassword(
                      credentials.password!,
                      fresh.password
                    ))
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
                  email: fresh.email,
                  name: fresh.name,
                  image: fresh.image,
                  sessionVersion: fresh.sessionVersion,
                  ...(secondFactor === 'recovery'
                    ? { authenticationMethod: 'recovery' as const }
                    : {}),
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
      },
    }),
    createCredentialsProvider({
      id: 'passkey',
      name: 'Passkey',
      credentials: {
        challengeId: { label: 'Challenge', type: 'text' },
        response: { label: 'Passkey response', type: 'text' },
        expectedUserId: { label: 'Account being confirmed', type: 'text' },
      },
      async authorize(credentials, req) {
        if (
          !credentials?.challengeId ||
          !credentials.response ||
          credentials.challengeId.length > 100 ||
          credentials.response.length > 65536 ||
          (credentials.expectedUserId?.length || 0) > 128
        )
          return null
        return trackLoginAttempt(
          'passkey',
          req.headers,
          { passkeyId: passkeyAttemptId(credentials?.response) },
          async () => {
            try {
              const ip = clientNetwork(headerRecord(req.headers)) ?? 'unknown'
              await securityLimit(`passkey-login:${ip}`, 100)
              const binding = readPasskeyChallengeCookie(req.headers?.cookie)
              const user = await authenticatePasskey(
                credentials.challengeId!,
                JSON.parse(credentials.response!) as AuthenticationResponseJSON,
                binding,
                credentials.expectedUserId
              )
              return {
                id: user.id,
                email: user.email,
                name: user.name,
                image: user.image,
                sessionVersion: user.sessionVersion,
              }
            } catch (error) {
              if (error instanceof SecurityError && error.status === 429)
                throw new Error(SignInError.TooManyAttempts)
              return null
            }
          }
        )
      },
    }),
    createCredentialsProvider({
      id: 'passkey-recovery',
      name: 'Passkey recovery',
      credentials: {
        email: { label: 'Email', type: 'email' },
        code: { label: 'Passkey recovery code', type: 'text' },
      },
      async authorize(credentials, req) {
        if (
          !credentials?.email ||
          !credentials.code ||
          credentials.email.length > 320 ||
          credentials.code.length > SECURITY_CODE_MAX_LENGTH
        )
          return null
        return trackLoginAttempt(
          'passkey-recovery',
          req.headers,
          { email: credentials?.email?.trim() },
          async () => {
            try {
              const ip = clientNetwork(headerRecord(req.headers)) ?? 'unknown'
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
              return {
                id: user.id,
                email: user.email,
                name: user.name,
                image: user.image,
                sessionVersion: user.sessionVersion,
              }
            } catch (error) {
              if (error instanceof SecurityError && error.status === 429)
                throw new Error(SignInError.TooManyAttempts)
              return null
            }
          }
        )
      },
    }),
  ],
  callbacks: {
    async signIn({ user, account, profile }) {
      if (account?.provider !== 'oidc') {
        return true
      }

      const config = await getConfig()
      const oidcConfig = config.settings.general.oidc
      const emailConfig = await getEmailConfig()
      const rawProfile = profile as OidcProfile
      const scopedProfile: OidcProfile = {
        ...rawProfile,
        sub: scopeOidcSubject(oidcConfig.issuer, rawProfile.sub),
      }

      const result = await resolveOidcUser(scopedProfile, {
        autoProvision: oidcConfig.autoProvision,
        requireEmailVerified: oidcConfig.requireEmailVerified,
        trustEmail: emailConfig.enabled && emailConfig.verification.trustOidc,
        emailEnabled: emailConfig.enabled,
      })

      if (!result.ok) {
        await recordFailedLogin('oidc', currentLoginMetadata(), {
          email: scopedProfile.email || undefined,
        })
        return oidcErrorPath(oidcErrorParams[result.reason])
      }

      const security = await prisma.user.findUnique({
        where: { id: result.user.id },
        select: { totpSecret: true, passkeyRequired: true },
      })
      if (security?.passkeyRequired || security?.totpSecret) {
        await recordFailedLogin('oidc', currentLoginMetadata(), {
          userId: result.user.id,
        })
        return oidcErrorPath(
          security.passkeyRequired
            ? 'OidcPasskeyRequired'
            : 'OidcTwoFactorRequired',
          true
        )
      }

      Object.assign(user, result.user)
      return true
    },
    async jwt({ token, user, account }): Promise<AuthJWT> {
      if (user) {
        const sessionUser = user as UserWithSession
        token.id = sessionUser.id
        token.image = sessionUser.image
        token.sessionVersion = sessionUser.sessionVersion
        token.name = sessionUser.name
        token.email = sessionUser.email
        token.authTime = Date.now()
        // Only the authorizer can establish recovery proof. Never accept it
        // from OAuth profile data or a client-triggered session update.
        token.authMethod =
          account?.provider === 'credentials' &&
          user.authenticationMethod === 'recovery'
            ? 'recovery'
            : account?.provider || 'credentials'
        const browserSession = await createBrowserSession(
          token.id,
          token.sessionVersion,
          token.authMethod,
          currentLoginMetadata()
        )
        token.sessionId = browserSession.id
      }

      return validateExistingToken(token)
    },
    async session({ session, token }): Promise<Session> {
      if (token) {
        const built = await buildSessionFromToken(token)
        if (built.expires) session.expires = built.expires
        session.user = { ...session.user, ...built.user }
      }
      return session
    },
  },
  events: {
    async signOut({ token }) {
      if (token?.id)
        await signOutBrowserSession(token.id, token.sessionId, token.name)
    },
  },
  pages: {
    signIn: SIGN_IN_PATH,
    newUser: '/auth/register',
  },
  session: {
    strategy: 'jwt',
    maxAge: BROWSER_SESSION_SECONDS,
  },
}

/** Normal application access; email management uses the restricted session directly. */
export async function getAccessSession(
  request?: Request
): Promise<Session | null> {
  const session = await getServerSession(request)
  return session?.user?.emailAccessRequired ? null : session
}

interface OidcRawProfile extends Record<string, unknown> {
  sub: string
  email?: string
  email_verified?: boolean
  name?: string
  picture?: string
}

function buildOidcProvider(
  oidc: FlareConfig['settings']['general']['oidc']
): OidcProviderConfig {
  return {
    id: 'oidc',
    name: oidc.buttonText || 'SSO',
    type: 'oauth',
    wellKnown: `${oidcIssuer(oidc)}/.well-known/openid-configuration`,
    clientId: oidc.clientId,
    clientSecret: oidc.clientSecret,
    authorization: { params: { scope: 'openid email profile' } },
    idToken: true,
    checks: ['pkce', 'state'],
    async profile(profile) {
      return {
        id: profile.sub,
        name: profile.name ?? null,
        email: profile.email ?? null,
        image: profile.picture ?? null,
      }
    },
  }
}

export async function getAuthOptions(): Promise<AuthOptions> {
  const config = await getConfig()
  const oidc = config.settings.general.oidc

  const providers = [...authOptions.providers]
  if (isOidcProviderConfigured(oidc)) {
    providers.push(buildOidcProvider(oidc))
  }

  return { ...authOptions, providers }
}
