import type { Prisma } from '@prisma/client'
import { createHash, randomBytes } from 'node:crypto'

import { setAuditActor, setAuditOutcome, setAuditTarget } from '@/lib/audit'
import { lockSettings, lockUserRow } from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { getEmailConfig } from '@/lib/email/config'
import { requiresEmailVerification } from '@/lib/email/policy'
import { holdsAdminScope, isAdminScope } from '@/lib/integrations/bearer-routes'
import { hashApiToken } from '@/lib/integrations/tokens'
import { administrationOn } from '@/lib/mcp/settings'
import { safeEqual } from '@/lib/security/safe-equal'

import { findClient } from './clients'
import {
  connectionExpired,
  connectionKey,
  countLiveConnections,
  effectiveScopes,
  lockConnection,
  revokeConnection,
} from './connections'
import {
  ACCESS_TOKEN_PREFIX,
  ACCESS_TOKEN_SECONDS,
  MAX_CONNECTIONS,
  MAX_SUCCESSORS,
  PAIRS_PER_HOUR,
  REFRESH_TOKEN_DAYS,
  REFRESH_TOKEN_PREFIX,
  ROTATION_LEEWAY_SECONDS,
} from './constants'
import { OAuthError } from './http'
import { isMcpResource, signInScopes } from './urls'

/** What the token endpoint answers a grant with (RFC 6749 section 5.1). */
export type TokenResponse = {
  access_token: string
  token_type: 'Bearer'
  expires_in: number
  refresh_token: string
  /** What these tokens can do right now: the grant within the pair's ceiling. */
  scope: string
}

/** A pair's own limit; without one the connection's grant applies as it is. */
type Ceiling = { narrowed: boolean; scopes: string[] }

const AUDIT_TARGET = 'agent_connection'
const HOUR = 60 * 60_000

const EMAIL_POLICY_USER_SELECT = {
  email: true,
  emailVerified: true,
  emailVerifiedFor: true,
  emailVerificationSource: true,
  emailExempt: true,
  createdAt: true,
} as const

/** One answer for every code or refresh token that cannot be used, whatever the reason. */
const invalidGrant = () =>
  new OAuthError(
    'invalid_grant',
    'The code or refresh token is not valid, has expired or was already used. Sign in again.'
  )

function required(fields: URLSearchParams, name: string): string {
  const value = fields.get(name)
  if (!value)
    throw new OAuthError('invalid_request', `The ${name} parameter is missing.`)
  return value
}

/** Tokens are for the MCP endpoint only; a request may say so, and may say nothing else. */
function checkResource(fields: URLSearchParams, request: Request) {
  const resource = fields.get('resource')
  if (resource !== null && !isMcpResource(resource, request))
    throw new OAuthError(
      'invalid_target',
      'Tokens are issued only for the MCP endpoint of this Flare instance.'
    )
}

async function registeredClient(fields: URLSearchParams) {
  const client = await findClient(required(fields, 'client_id'))
  if (!client)
    throw new OAuthError(
      'invalid_client',
      'This client is not registered with this Flare instance. Register again.'
    )
  return client
}

/** 256 random bits behind a prefix that says what kind of secret it is. */
const newSecret = (prefix: string) =>
  prefix + randomBytes(32).toString('base64url')

/** Creates a token pair on a connection and answers it. Only digests are stored. */
async function issuePair(
  tx: Prisma.TransactionClient,
  connection: { id: string; scopes: string[] },
  ceiling: Ceiling,
  parentId: string | null,
  now: Date
): Promise<TokenResponse> {
  const access = newSecret(ACCESS_TOKEN_PREFIX)
  const refresh = newSecret(REFRESH_TOKEN_PREFIX)
  await tx.agentToken.create({
    data: {
      connectionId: connection.id,
      accessHash: hashApiToken(access),
      accessExpiresAt: new Date(now.getTime() + ACCESS_TOKEN_SECONDS * 1000),
      refreshHash: hashApiToken(refresh),
      refreshExpiresAt: new Date(
        now.getTime() + REFRESH_TOKEN_DAYS * 24 * 60 * 60_000
      ),
      narrowed: ceiling.narrowed,
      scopes: ceiling.scopes,
      parentId,
      // The same clock as the expiries, and as the hourly limit that counts by it.
      createdAt: now,
    },
  })
  return {
    access_token: access,
    token_type: 'Bearer',
    expires_in: ACCESS_TOKEN_SECONDS,
    refresh_token: refresh,
    scope: effectiveScopes(connection.scopes, ceiling).join(' '),
  }
}

/** RFC 7636: 43 to 128 unreserved characters. */
const VERIFIER = /^[A-Za-z0-9\-._~]{43,128}$/

/** Whether a verifier is the one whose S256 challenge the code was issued for. */
function pkceMatches(verifier: string, challenge: string): boolean {
  return safeEqual(
    createHash('sha256').update(verifier).digest('base64url'),
    challenge
  )
}

/** A refusal that ended a connection: recorded as a denial, with the connection as its target. */
function recordEnded(connection: { id: string; clientName: string }) {
  setAuditOutcome('denied')
  setAuditTarget({
    type: AUDIT_TARGET,
    id: connection.id,
    name: connection.clientName,
  })
}

/**
 * Redeems an authorization code for a new connection and its first token
 * pair. Everything happens in one transaction that the account's row lock
 * opens, so it takes turns with signing the account out everywhere. Claiming
 * the code's row decides which of two simultaneous requests wins. A code that
 * comes back after it was used ends the connection its first use made, and a
 * request that fails a check uses the code up: nobody gets a second guess.
 */
export async function exchangeCode(
  fields: URLSearchParams,
  request: Request
): Promise<TokenResponse> {
  const code = required(fields, 'code')
  const redirectUri = required(fields, 'redirect_uri')
  const verifier = required(fields, 'code_verifier')
  if (!VERIFIER.test(verifier))
    throw new OAuthError(
      'invalid_request',
      'code_verifier must be 43 to 128 letters, digits, "-", ".", "_" or "~".'
    )
  checkResource(fields, request)
  const client = await registeredClient(fields)
  const hash = hashApiToken(code)
  const issued = await prisma.oAuthCode.findUnique({
    where: { hash },
    select: { userId: true, scopes: true },
  })
  if (!issued) throw invalidGrant()
  const emailConfig = await getEmailConfig()
  // A code that grants an administration scope takes turns with the switch:
  // the settings lock first, before the account's row. Turning
  // administration off strips codes, and so can only take scopes away from
  // this one, never add one, after it was read here.
  const administering = holdsAdminScope(issued.scopes)

  const outcome = await prisma.$transaction(async (tx) => {
    let administration = false
    if (administering) {
      await lockSettings(tx)
      administration = await administrationOn(tx)
    }
    await lockUserRow(tx, issued.userId)
    const now = new Date()
    const { count } = await tx.oAuthCode.updateMany({
      where: { hash, usedAt: null, expiresAt: { gt: now } },
      data: { usedAt: now },
    })
    const row = await tx.oAuthCode.findUnique({
      where: { hash },
      include: {
        user: {
          select: {
            name: true,
            sessionVersion: true,
            ...EMAIL_POLICY_USER_SELECT,
          },
        },
      },
    })
    if (!row) return { refused: 'grant' as const }
    if (!count) {
      // Expired, or presented a second time. Whoever holds a used code may
      // not be who redeemed it, so what its first use made ends now.
      const first = row.usedAt && row.connectionId
      const connection = first
        ? await tx.agentConnection.findUnique({ where: { id: first } })
        : null
      const ended =
        connection !== null &&
        (await revokeConnection(tx, { id: connection.id }, 'code-reuse'))
      return { refused: 'grant' as const, ended: ended ? connection : null }
    }
    if (
      // Signing the account out everywhere deletes its codes. This holds
      // even if one outlived that: a code is good only for the session
      // version that approved it, read here under the account's lock.
      row.sessionVersion !== row.user.sessionVersion ||
      row.clientId !== client.id ||
      row.redirectUri !== redirectUri ||
      !pkceMatches(verifier, row.codeChallenge) ||
      requiresEmailVerification(row.user, emailConfig, now)
    )
      return { refused: 'grant' as const }
    if ((await countLiveConnections(tx, row.userId, now)) >= MAX_CONNECTIONS)
      return { refused: 'limit' as const }
    // Turned off since the person approved: the connection is made without
    // the administration scopes, as turning it off a moment later would
    // have left it, and the answer's `scope` says what was granted. A code
    // that granted nothing else grants nothing.
    const scopes = signInScopes(row.scopes).filter(
      (scope) => administration || !isAdminScope(scope)
    )
    if (!scopes.length) return { refused: 'grant' as const }
    // The code proves the account approved this; from here it is the actor.
    setAuditActor({ id: row.userId, name: row.user.name })
    const connection = await tx.agentConnection.create({
      data: {
        userId: row.userId,
        clientId: client.id,
        clientName: client.name,
        redirectUri: row.redirectUri,
        scopes,
      },
    })
    const tokens = await issuePair(
      tx,
      connection,
      { narrowed: false, scopes: [] },
      null,
      now
    )
    await tx.oAuthCode.update({
      where: { hash },
      data: { connectionId: connection.id },
    })
    return { tokens, connection, userName: row.user.name }
  })

  if ('refused' in outcome) {
    if (outcome.refused === 'limit')
      throw new OAuthError(
        'invalid_grant',
        `This account already has ${MAX_CONNECTIONS} connected agents. Disconnect one in Flare, then sign in again.`
      )
    if (outcome.ended) recordEnded(outcome.ended)
    throw invalidGrant()
  }
  const { connection } = outcome
  setAuditActor({
    id: connection.userId,
    name: outcome.userName,
    tokenId: connectionKey(connection.id),
  })
  setAuditTarget({
    type: AUDIT_TARGET,
    id: connection.id,
    name: connection.clientName,
  })
  return outcome.tokens
}

/**
 * Exchanges a refresh token for a new pair. A refresh token is used once:
 *
 * - Not used before: it is marked rotated and a successor pair is issued,
 *   unless the connection was issued 30 pairs in the last hour. That answers
 *   `429` and uses nothing up.
 * - Used less than a minute ago: another successor is issued, up to five in
 *   all. A response can be lost on the way, and two windows of one editor can
 *   share a stored token.
 * - Used longer ago: someone kept an old token. The connection ends, with
 *   every pair it had.
 *
 * `scope` narrows the successor to that set, which must be within what the
 * redeemed token could do; without it the successor keeps its predecessor's
 * ceiling.
 */
export async function refreshTokens(
  fields: URLSearchParams,
  request: Request
): Promise<TokenResponse> {
  const presented = required(fields, 'refresh_token')
  checkResource(fields, request)
  const client = await registeredClient(fields)
  if (!presented.startsWith(REFRESH_TOKEN_PREFIX)) throw invalidGrant()
  const refreshHash = hashApiToken(presented)
  const requested = (fields.get('scope') ?? '').split(' ').filter(Boolean)
  const issued = await prisma.agentToken.findUnique({
    where: { refreshHash },
    select: { connectionId: true },
  })
  if (!issued) throw invalidGrant()
  const emailConfig = await getEmailConfig()

  const outcome = await prisma.$transaction(async (tx) => {
    await lockConnection(tx, issued.connectionId)
    // Read again under the lock: this is the token as it stands now.
    const token = await tx.agentToken.findUnique({
      where: { refreshHash },
      include: {
        connection: {
          include: {
            user: { select: EMAIL_POLICY_USER_SELECT },
          },
        },
      },
    })
    const now = new Date()
    // A connection with an administration scope ends 30 days after it was
    // authorized; a refresh does not extend that.
    if (
      !token ||
      token.connection.revokedAt ||
      connectionExpired(token.connection, now)
    )
      return { refused: 'grant' as const }
    const { connection } = token
    // An old token coming back is a replay whatever else the request says:
    // decided first, so a wrong client or scope beside it changes nothing.
    const usedAt = token.rotatedAt?.getTime()
    if (
      usedAt !== undefined &&
      now.getTime() - usedAt >= ROTATION_LEEWAY_SECONDS * 1000
    ) {
      await revokeConnection(tx, { id: connection.id }, 'replay')
      return { refused: 'replay' as const, connection }
    }
    if (
      token.refreshExpiresAt <= now ||
      // A token is bound to the client it was issued to.
      connection.clientId !== client.id
    )
      return { refused: 'grant' as const }
    if (requiresEmailVerification(connection.user, emailConfig, now))
      return { refused: 'email' as const }
    let ceiling: Ceiling = { narrowed: token.narrowed, scopes: token.scopes }
    if (requested.length) {
      const held = new Set(effectiveScopes(connection.scopes, token))
      // Checked before the token is used up, so asking for too much costs nothing.
      if (!requested.every((scope) => held.has(scope)))
        return { refused: 'scope' as const }
      ceiling = { narrowed: true, scopes: signInScopes(requested) }
    }
    // The hourly limit, for a token nobody used yet. Asked once the replay
    // and the grant are decided, so it hides neither, and before the token
    // is used up, so the token is still good when there is room. A token
    // used a moment ago is let past: telling its client to wait would turn
    // the retry of a lost answer into a replay.
    if (!token.rotatedAt) {
      const recent = await tx.agentToken.findMany({
        where: {
          connectionId: connection.id,
          createdAt: { gt: new Date(now.getTime() - HOUR) },
        },
        orderBy: { createdAt: 'desc' },
        take: PAIRS_PER_HOUR,
        select: { createdAt: true },
      })
      if (recent.length >= PAIRS_PER_HOUR)
        // Room opens once the PAIRS_PER_HOUR-th newest pair is an hour old,
        // leaving strictly fewer than PAIRS_PER_HOUR pairs in the window even
        // when leeway retries pushed the hour's total above the limit.
        return {
          refused: 'limit' as const,
          retryAfter: Math.max(
            1,
            Math.ceil(
              (recent[PAIRS_PER_HOUR - 1].createdAt.getTime() +
                HOUR -
                now.getTime()) /
                1000
            )
          ),
        }
    }
    const { count } = await tx.agentToken.updateMany({
      where: { id: token.id, rotatedAt: null },
      data: { rotatedAt: now },
    })
    // Not the first to use it, but within the leeway: one more successor,
    // while there is room for one.
    if (
      !count &&
      (await tx.agentToken.count({ where: { parentId: token.id } })) >=
        MAX_SUCCESSORS
    )
      return { refused: 'grant' as const }
    return { tokens: await issuePair(tx, connection, ceiling, token.id, now) }
  })

  if (!('refused' in outcome)) return outcome.tokens
  if (outcome.refused === 'email')
    throw new OAuthError(
      'temporarily_unavailable',
      'Verify your email address before refreshing this connection.',
      503
    )
  if (outcome.refused === 'scope')
    throw new OAuthError(
      'invalid_scope',
      'scope asks for more than this refresh token was granted.'
    )
  if (outcome.refused === 'limit')
    // Not `invalid_grant`, which makes a client drop its tokens and send
    // the person to sign in again. After this answer it keeps them.
    throw new OAuthError(
      'temporarily_unavailable',
      'This connection refreshed its tokens too often in the last hour. Try again later.',
      429,
      { 'Retry-After': String(outcome.retryAfter) }
    )
  if (outcome.refused === 'replay') recordEnded(outcome.connection)
  throw invalidGrant()
}

/**
 * RFC 7009: ends the connection a refresh or access token belongs to, with
 * every pair it has. Holding any token of a connection is enough to end it,
 * and a token Flare does not know is answered the same way as one it revoked.
 */
export async function revokeByToken(token: string): Promise<void> {
  const hash = hashApiToken(token)
  const where = token.startsWith(ACCESS_TOKEN_PREFIX)
    ? { accessHash: hash }
    : token.startsWith(REFRESH_TOKEN_PREFIX)
      ? { refreshHash: hash }
      : null
  if (!where) return
  const pair = await prisma.agentToken.findUnique({
    where,
    select: {
      connection: {
        select: {
          id: true,
          clientName: true,
          userId: true,
          user: { select: { name: true } },
        },
      },
    },
  })
  if (!pair) return
  const { connection } = pair
  setAuditActor({
    id: connection.userId,
    name: connection.user.name,
    tokenId: connectionKey(connection.id),
  })
  setAuditTarget({
    type: AUDIT_TARGET,
    id: connection.id,
    name: connection.clientName,
  })
  await prisma.$transaction((tx) =>
    revokeConnection(tx, { id: connection.id }, 'revoked')
  )
}
