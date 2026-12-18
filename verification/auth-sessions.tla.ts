/**
 * Formal TLA-ts model of Flare Browser Sessions & Session Revocation.
 *
 * Verifies:
 *   - lib/auth/sessions.ts (createBrowserSession, findBrowserSession,
 *     validateBrowserSession, revokeBrowserSessions, revokeOtherBrowserSessions,
 *     signOutBrowserSession)
 *   - lib/auth/security/service.ts (revokeSecuritySessions / sessionRevocation)
 *   - app/api/users/[id]/sessions/route.ts (admin session revocation with lockUserRow)
 */

type SessionSlot = 's1' | 's2'
type LockStage = 'idle' | 'holding'
type AdminRevokeStage = 'idle' | 'holding_user_lock'

let userSessionVersion = 1
let now = 1

// Owner's two browser sessions
let s1Exists = true
let s1Version = 1
let s1Revoked = false
let s1Expired = false
let s1LastSeen = 1

let s2Exists = false
let s2Version = 0
let s2Revoked = false
let s2Expired = false
let s2LastSeen = 0

// Foreign user's session (cross-account isolation state)
let foreignSessionLive = true

// Pending login capturing pre-transaction sessionVersion snapshot
let loginPending = false
let loginSnapshotVersion = 0

// Pending validateBrowserSession activity write after findBrowserSession read
let validatePending: 'none' | SessionSlot = 'none'

// Pending security challenge & OAuth agent connection state
let pendingChallenges = 0
let activeAgents = 1

// Concurrency between challenge creation (locks User row) and admin session revoke
let challengeCreateTx: LockStage = 'idle'
let adminRevokeTx: AdminRevokeStage = 'idle'

function isSessionLive(slot: SessionSlot): boolean {
  if (slot === 's1') {
    return (
      s1Exists && !s1Revoked && !s1Expired && s1Version === userSessionVersion
    )
  }
  return (
    s2Exists && !s2Revoked && !s2Expired && s2Version === userSessionVersion
  )
}

// --- Concurrent login with version fencing ---

export function startLogin() {
  if (loginPending || s2Exists) return
  loginPending = true
  loginSnapshotVersion = userSessionVersion
}

export function finishCreateBrowserSession() {
  if (!loginPending || challengeCreateTx !== 'idle' || adminRevokeTx !== 'idle')
    return
  loginPending = false
  // createBrowserSession locks User row and fences against version mismatch
  if (loginSnapshotVersion !== userSessionVersion) return
  s2Exists = true
  s2Version = userSessionVersion
  s2Revoked = false
  s2Expired = false
  s2LastSeen = now
}

// --- Two-step validateBrowserSession (find + throttled updateMany) ---

export function startValidateSession(slot: SessionSlot) {
  if (validatePending !== 'none') return
  if (!isSessionLive(slot)) return
  // Only needs an activity write when lastSeen is older than the 60s window
  if (slot === 's1' && s1LastSeen >= now) return
  if (slot === 's2' && s2LastSeen >= now) return
  validatePending = slot
}

export function finishValidateActivityWrite() {
  if (validatePending === 'none') return
  const slot = validatePending
  validatePending = 'none'
  // updateMany WHERE id = slot AND userId = owner AND revokedAt IS NULL AND lastSeenAt < now
  if (slot === 's1' && s1Exists && !s1Revoked && s1LastSeen < now) {
    s1LastSeen = now
  }
  if (slot === 's2' && s2Exists && !s2Revoked && s2LastSeen < now) {
    s2LastSeen = now
  }
}

// --- Session revocations & sign-out ---

export function revokeSingleSession(
  caller: SessionSlot,
  target: SessionSlot | 'foreign'
) {
  if (challengeCreateTx !== 'idle' || adminRevokeTx !== 'idle') return
  if (!isSessionLive(caller)) return
  // WHERE id = target AND userId = owner: foreign sessions never match
  const targetOwner: 'owner' | 'other' =
    target === 'foreign' ? 'other' : 'owner'
  if (targetOwner !== 'owner') return
  if (target === 'foreign') foreignSessionLive = false
  if (target === 's1' && isSessionLive('s1')) s1Revoked = true
  if (target === 's2' && isSessionLive('s2')) s2Revoked = true
}

export function revokeOtherSessions(caller: SessionSlot) {
  if (challengeCreateTx !== 'idle' || adminRevokeTx !== 'idle') return
  if (!isSessionLive(caller)) return
  // Leaves caller live and userSessionVersion unchanged
  if (caller === 's1' && isSessionLive('s2')) s2Revoked = true
  if (caller === 's2' && isSessionLive('s1')) s1Revoked = true
}

export function revokeAllSessions(caller: SessionSlot) {
  if (challengeCreateTx !== 'idle' || adminRevokeTx !== 'idle') return
  if (!isSessionLive(caller) || userSessionVersion >= 2) return
  if (isSessionLive('s1')) s1Revoked = true
  if (isSessionLive('s2')) s2Revoked = true
  pendingChallenges = 0
  activeAgents = 0
  userSessionVersion += 1
}

export function signOutSession(slot: SessionSlot) {
  if (slot === 's1' && s1Exists && !s1Revoked) s1Revoked = true
  if (slot === 's2' && s2Exists && !s2Revoked) s2Revoked = true
}

export function expireSession(slot: SessionSlot) {
  if (!isSessionLive(slot)) return
  if (slot === 's1') s1Expired = true
  if (slot === 's2') s2Expired = true
}

export function advanceClock() {
  if (now >= 2) return
  now += 1
}

// --- Concurrent challenge creation (holds User FOR UPDATE) vs admin revoke ---

export function startChallengeCreation() {
  if (
    challengeCreateTx !== 'idle' ||
    adminRevokeTx !== 'idle' ||
    pendingChallenges > 0
  )
    return
  // Acquires lockSecurityUser (User FOR UPDATE)
  challengeCreateTx = 'holding'
}

export function finishChallengeCreation() {
  if (challengeCreateTx !== 'holding') return
  challengeCreateTx = 'idle'
  pendingChallenges = 1
}

// FIXED DELETE /api/users/[id]/sessions:
// Acquires lockUserRow(tx, id) FIRST, then runs revokeSecuritySessions(tx, id).
export function startAdminRevokeSessions() {
  if (
    adminRevokeTx !== 'idle' ||
    challengeCreateTx !== 'idle' ||
    userSessionVersion >= 2
  )
    return
  // Holds User FOR UPDATE while clearing challenges and agent connections
  pendingChallenges = 0
  activeAgents = 0
  adminRevokeTx = 'holding_user_lock'
}

export function finishAdminRevokeSessions() {
  if (adminRevokeTx !== 'holding_user_lock') return
  adminRevokeTx = 'idle'
  userSessionVersion += 1
}

// --- Invariants ---

/** Cross-account isolation: owner actions never revoke foreign account sessions. */
export function foreignSessionIsolated(): boolean {
  return foreignSessionLive
}

/** A newly created session never outruns the current user session version. */
export function sessionVersionsBoundedByUser(): boolean {
  return (
    (!s1Exists || s1Version <= userSessionVersion) &&
    (!s2Exists || s2Version <= userSessionVersion)
  )
}

/** Admin session revocation must leave zero pending challenges and zero active agents upon commit.
 * @always
 */
export function noDanglingChallengeAfterAdminRevoke(before: {
  adminRevokeTx: AdminRevokeStage
}): boolean {
  if (
    before.adminRevokeTx === 'holding_user_lock' &&
    adminRevokeTx === 'idle'
  ) {
    return pendingChallenges === 0 && activeAgents === 0
  }
  return true
}

// --- Temporal action properties ---

/** @always */
export function revokedSessionsNeverResurrect(before: {
  s1Revoked: boolean
  s2Revoked: boolean
}): boolean {
  return (!before.s1Revoked || s1Revoked) && (!before.s2Revoked || s2Revoked)
}

/** @always */
export function activityWriteNeverMutatesRevokedSession(before: {
  s1Revoked: boolean
  s1LastSeen: number
  s2Revoked: boolean
  s2LastSeen: number
}): boolean {
  return (
    (!before.s1Revoked || s1LastSeen === before.s1LastSeen) &&
    (!before.s2Revoked || s2LastSeen === before.s2LastSeen)
  )
}

/** @always */
export function userSessionVersionMonotonic(before: {
  userSessionVersion: number
}): boolean {
  return userSessionVersion >= before.userSessionVersion
}
