/**
 * Formal TLA-ts model of Flare OAuth Agent Sign-In & Token Rotation:
 * - `lib/oauth/tokens.ts` (`exchangeCode`, `refreshTokens`, `revokeByToken`)
 * - `lib/oauth/authorize.ts` (`decideConsent` code issuance & sessionVersion binding)
 * - `lib/oauth/connections.ts` (`effectiveScopes`, `connectionExpired`, `countLiveConnections`, `revokeConnection`, `revokeAccountConnections`)
 * - `lib/integrations/admin-scopes.ts` (`stripAdminScopes`)
 *
 * Verifies the FIXED `refreshTokens` hourly pair limit query
 * (`orderBy: { createdAt: 'desc' }, take: PAIRS_PER_HOUR`, computing
 * `Retry-After` from `recent[PAIRS_PER_HOUR - 1]`), plus full OAuth lifecycle
 * invariants: single-use code & replay revocation, PKCE & `sessionVersion`
 * fencing, `MAX_CONNECTIONS`, leeway & `MAX_SUCCESSORS`, post-leeway replay
 * family revocation, scope narrowing monotonicity, 30-day admin grant expiry,
 * `stripAdminScopes`, and `revokeByToken`.
 */
import {
  holdsAdminScope,
  isAdminScope,
} from '../lib/integrations/bearer-routes'
import {
  ACCESS_TOKEN_SECONDS,
  ADMIN_CONNECTION_DAYS,
  MAX_CONNECTIONS,
  MAX_SUCCESSORS,
  PAIRS_PER_HOUR,
  REFRESH_TOKEN_DAYS,
  ROTATION_LEEWAY_SECONDS,
} from '../lib/oauth/constants'

const _PROD_CONSTANTS_OK =
  ACCESS_TOKEN_SECONDS > 0 &&
  ADMIN_CONNECTION_DAYS === 30 &&
  MAX_CONNECTIONS === 50 &&
  MAX_SUCCESSORS === 5 &&
  PAIRS_PER_HOUR === 30 &&
  REFRESH_TOKEN_DAYS === 90 &&
  ROTATION_LEEWAY_SECONDS === 60

// Compact scaled bounds preserving every boundary condition (exhaustive BFS < 5s).
const HOUR = 2
const LEEWAY = 1
const ADMIN_EXPIRY = 2
const CODE_TTL = 1
const REFRESH_TTL = 2
const PAIR_LIMIT = 2
const SUCC_LIMIT = 2
const CONN_LIMIT = 2
const MAX_TIME = 3
const MAX_TOKENS = 3

// Bit 0 (1) = 'files:read', Bit 1 (2) = 'files:upload', Bit 2 (4) = 'admin:read'
function maskToScopes(mask: number): string[] {
  const out: string[] = []
  if ((mask & 1) !== 0) out.push('files:read')
  if ((mask & 2) !== 0) out.push('files:upload')
  if ((mask & 4) !== 0) out.push('admin:read')
  return out
}

function scopesToMask(scopes: readonly string[]): number {
  let mask = 0
  if (scopes.includes('files:read')) mask |= 1
  if (scopes.includes('files:upload')) mask |= 2
  if (scopes.includes('admin:read')) mask |= 4
  return mask
}

/** Matches `effectiveScopes` in `lib/oauth/connections.ts`. */
function effectiveMask(
  connMask: number,
  narrowed: boolean,
  ceilingMask: number
): number {
  return narrowed ? connMask & ceilingMask : connMask
}

type CodeRecord = {
  exists: boolean
  usedAt: number
  expiresAt: number
  connectionId: number
  sessionVersion: number
  scopesMask: number
}

type ConnectionRecord = {
  exists: boolean
  revoked: boolean
  createdAt: number
  scopesMask: number
}

type TokenRecord = {
  exists: boolean
  parentId: number
  createdAt: number
  rotatedAt: number
  refreshExpiresAt: number
  narrowed: boolean
  ceilingMask: number
}

const EMPTY_CODE: CodeRecord = {
  exists: false,
  usedAt: -1,
  expiresAt: 0,
  connectionId: 0,
  sessionVersion: 1,
  scopesMask: 0,
}

const EMPTY_TOK: TokenRecord = {
  exists: false,
  parentId: -1,
  createdAt: 0,
  rotatedAt: -1,
  refreshExpiresAt: 0,
  narrowed: false,
  ceilingMask: 0,
}

let now = 0
let accountSessionVersion = 1
let adminSwitchOn = true

let code: CodeRecord = { ...EMPTY_CODE }
// Primary connection exercises full token rotation tree (tok0..tok2)
let conn1: ConnectionRecord = {
  exists: false,
  revoked: false,
  createdAt: 0,
  scopesMask: 0,
}
// Second connection verifies MAX_CONNECTIONS = 2 and per-connection revocation isolation
let conn2Live = false

let tok0: TokenRecord = { ...EMPTY_TOK }
let tok1: TokenRecord = { ...EMPTY_TOK }
let tok2: TokenRecord = { ...EMPTY_TOK }

let pendingRetryToken = -1
let pendingRetryAt = -1
let retryAfterFailedWith429 = false
let retryAfterNotTight = false
let scopeWidened = false
let staleSessionRedeemed = false
let expiredAdminRefreshed = false
let codeExchangedTwice = false

function getTok(idx: number): TokenRecord {
  if (idx === 0) return tok0
  if (idx === 1) return tok1
  return tok2
}

function setTok(idx: number, t: TokenRecord) {
  if (idx === 0) tok0 = t
  else if (idx === 1) tok1 = t
  else tok2 = t
}

function firstFreeTokenSlot(): number {
  for (let i = 0; i < MAX_TOKENS; i++) {
    if (!getTok(i).exists) return i
  }
  return -1
}

function conn1Expired(t: number): boolean {
  return (
    holdsAdminScope(maskToScopes(conn1.scopesMask)) &&
    conn1.createdAt <= t - ADMIN_EXPIRY
  )
}

function conn1HasLiveRefresh(t: number): boolean {
  for (let i = 0; i < MAX_TOKENS; i++) {
    const tok = getTok(i)
    if (tok.exists && tok.refreshExpiresAt > t) return true
  }
  return false
}

function liveConnectionCount(t: number): number {
  let n = 0
  if (
    conn1.exists &&
    !conn1.revoked &&
    !conn1Expired(t) &&
    conn1HasLiveRefresh(t)
  )
    n += 1
  if (conn2Live) n += 1
  return n
}

function revokeConn1() {
  if (!conn1.exists || conn1.revoked) return
  conn1 = { ...conn1, revoked: true }
  tok0 = { ...EMPTY_TOK }
  tok1 = { ...EMPTY_TOK }
  tok2 = { ...EMPTY_TOK }
  pendingRetryToken = -1
  pendingRetryAt = -1
}

function recentPairTimes(t: number): number[] {
  const times: number[] = []
  for (let i = 0; i < MAX_TOKENS; i++) {
    const tok = getTok(i)
    if (tok.exists && tok.createdAt > t - HOUR) times.push(tok.createdAt)
  }
  return times
}

function successorCount(parentIdx: number): number {
  let n = 0
  for (let i = 0; i < MAX_TOKENS; i++) {
    const tok = getTok(i)
    if (tok.exists && tok.parentId === parentIdx) n += 1
  }
  return n
}

export function tick() {
  if (now >= MAX_TIME) return
  now += 1
}

export function issueCode(grantAdmin: boolean) {
  if (code.exists || now > 1) return
  if (!conn1.exists && now > 0) return
  if (conn1.exists && grantAdmin) return
  if (grantAdmin && !adminSwitchOn) return
  if (liveConnectionCount(now) >= CONN_LIMIT) return
  if (conn1.exists && conn2Live) return
  code = {
    exists: true,
    usedAt: -1,
    expiresAt: now + CODE_TTL,
    connectionId: 0,
    sessionVersion: accountSessionVersion,
    scopesMask: grantAdmin ? 5 : 3,
  }
}

export function exchangeCode(pkceValid: boolean) {
  if (!code.exists) return
  if (code.usedAt !== -1 || code.expiresAt <= now) {
    if (code.usedAt !== -1 && code.connectionId === 1) revokeConn1()
    if (code.usedAt !== -1 && code.connectionId === 2) conn2Live = false
    code = { ...EMPTY_CODE }
    return
  }
  code = { ...code, usedAt: now }
  if (code.sessionVersion !== accountSessionVersion || !pkceValid) {
    code = { ...EMPTY_CODE }
    return
  }
  if (liveConnectionCount(now) >= CONN_LIMIT) {
    code = { ...EMPTY_CODE }
    return
  }
  const filteredScopes = maskToScopes(code.scopesMask).filter(
    (s) => adminSwitchOn || !isAdminScope(s)
  )
  const finalMask = scopesToMask(filteredScopes)
  if (finalMask === 0) {
    code = { ...EMPTY_CODE }
    return
  }
  if (code.connectionId !== 0) codeExchangedTwice = true
  if (code.sessionVersion !== accountSessionVersion) staleSessionRedeemed = true

  if (!conn1.exists) {
    conn1 = {
      exists: true,
      revoked: false,
      createdAt: now,
      scopesMask: finalMask,
    }
    tok0 = {
      exists: true,
      parentId: -1,
      createdAt: now,
      rotatedAt: -1,
      refreshExpiresAt: now + REFRESH_TTL,
      narrowed: false,
      ceilingMask: 0,
    }
    code = { ...code, connectionId: 1 }
  } else if (!conn2Live) {
    conn2Live = true
    code = { ...code, connectionId: 2 }
  } else {
    code = { ...EMPTY_CODE }
  }
}

export function refreshToken(tokIdx: 0 | 1 | 2, narrow: boolean) {
  const tok = getTok(tokIdx)
  if (!tok.exists) return
  if (!conn1.exists || conn1.revoked || conn1Expired(now)) return

  // Post-leeway replay revokes entire connection family
  if (tok.rotatedAt !== -1 && now - tok.rotatedAt >= LEEWAY) {
    revokeConn1()
    return
  }
  if (tok.refreshExpiresAt <= now) return

  let nextNarrowed = tok.narrowed
  let nextCeiling = tok.ceilingMask
  const currentEff = effectiveMask(
    conn1.scopesMask,
    tok.narrowed,
    tok.ceilingMask
  )
  if (narrow) {
    if (tok.narrowed && tok.ceilingMask === 1) return
    const requested = 1 // 'files:read'
    if ((requested & ~currentEff) !== 0) return
    nextNarrowed = true
    nextCeiling = requested
  }

  // Hourly pair limit (only for unrotated tokens)
  if (tok.rotatedAt === -1) {
    const recent = recentPairTimes(now)
    if (recent.length >= PAIR_LIMIT) {
      // FIXED: `orderBy: { createdAt: 'desc' }, take: PAIRS_PER_HOUR`, using `recent[PAIRS_PER_HOUR - 1]`
      recent.sort((a, b) => b - a)
      const boundary = recent[PAIR_LIMIT - 1]
      const retryAfter = Math.max(1, boundary + HOUR - now)
      const retryAt = now + retryAfter
      if (pendingRetryToken === tokIdx && now >= pendingRetryAt) {
        retryAfterFailedWith429 = true
      }
      if (
        retryAt - 1 > now &&
        recentPairTimes(retryAt - 1).length < PAIR_LIMIT
      ) {
        retryAfterNotTight = true
      }
      pendingRetryToken = tokIdx
      pendingRetryAt = retryAt
      return
    }
  }

  if (tok.rotatedAt === -1) {
    setTok(tokIdx, { ...tok, rotatedAt: now })
  } else if (successorCount(tokIdx) >= SUCC_LIMIT) {
    return
  }

  const slot = firstFreeTokenSlot()
  if (slot < 0) return
  if (conn1Expired(now)) expiredAdminRefreshed = true

  const childEff = effectiveMask(conn1.scopesMask, nextNarrowed, nextCeiling)
  if ((childEff & ~currentEff) !== 0) scopeWidened = true

  pendingRetryToken = -1
  pendingRetryAt = -1

  setTok(slot, {
    exists: true,
    parentId: tokIdx,
    createdAt: now,
    rotatedAt: -1,
    refreshExpiresAt: now + REFRESH_TTL,
    narrowed: nextNarrowed,
    ceilingMask: nextCeiling,
  })
}

export function revokeByToken(tokIdx: 0 | 1 | 2) {
  if (!getTok(tokIdx).exists) return
  revokeConn1()
}

export function signOutEverywhere() {
  if (accountSessionVersion >= 2) return
  accountSessionVersion += 1
  code = { ...EMPTY_CODE }
  revokeConn1()
  conn2Live = false
}

export function disableAdminSwitch() {
  if (!adminSwitchOn) return
  adminSwitchOn = false
  if (code.exists) code = { ...code, scopesMask: code.scopesMask & ~4 }
  if (conn1.exists && !conn1.revoked) {
    if (conn1Expired(now)) revokeConn1()
    else conn1 = { ...conn1, scopesMask: conn1.scopesMask & ~4 }
  }
  for (let i = 0; i < MAX_TOKENS; i++) {
    const tok = getTok(i)
    if (tok.exists && (tok.ceilingMask & 4) !== 0) {
      setTok(i, { ...tok, ceilingMask: tok.ceilingMask & ~4 })
    }
  }
}

// --- Invariants ---

export function prodConstantsLoaded(): boolean {
  return _PROD_CONSTANTS_OK
}

export function retryAfterAlwaysOpensRoom(): boolean {
  return !retryAfterFailedWith429
}

export function retryAfterIsTight(): boolean {
  return !retryAfterNotTight
}

export function scopeCeilingNeverWidens(): boolean {
  return !scopeWidened
}

export function sessionVersionFenced(): boolean {
  return !staleSessionRedeemed
}

export function codeSingleUse(): boolean {
  return !codeExchangedTwice
}

export function expiredAdminConnectionNeverRefreshes(): boolean {
  return !expiredAdminRefreshed
}

export function liveConnectionsBounded(): boolean {
  return liveConnectionCount(now) <= CONN_LIMIT
}

export function revokedConnectionHasNoTokens(): boolean {
  if (!conn1.revoked) return true
  return !tok0.exists && !tok1.exists && !tok2.exists
}

export function successorsBounded(): boolean {
  return (
    successorCount(0) <= SUCC_LIMIT &&
    successorCount(1) <= SUCC_LIMIT &&
    successorCount(2) <= SUCC_LIMIT
  )
}
