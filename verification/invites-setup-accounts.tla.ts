/**
 * Formal TLA-ts model of Flare Invites, Setup Bootstrap, Public Registration,
 * Account Email/Public-ID Claims & Role Mutation Edge Cases.
 *
 * Verifies:
 *   - app/api/setup/route.ts (concurrent first-admin setup bootstrap)
 *   - app/api/auth/register/route.ts (public registration recheck under lockRoleChanges & invite redemption)
 *   - lib/invites/service.ts & lib/invites/policy.ts (createInvite, redeemInvite,
 *     revokeInvite preserving terminal states, activeInvites limit, maxUses, expiration, creator demotion/paused)
 *   - lib/users/email-claim.ts & lib/users/public-id-claim.ts (unique claims)
 *   - lib/users/admin.ts (updateUser roleIds / addRoleIds / removeRoleIds)
 */

type InviteCoreStatus = 'none' | 'active' | 'used' | 'expired' | 'revoked'
type PublicRegStage = 'idle' | 'hashing'
type EmailVal = 'none' | 'alice@x' | 'ALICE@x' | 'bob@x'
type PublicIdVal = 'none' | 'id1' | 'id2' | 'admin'

// --- Setup bootstrap state ---
let setupComplete = false
let setupWinners = 0
let registrationsEnabled = true
let emailEnabled = true

// --- Public registration TOCTOU state ---
let publicRegTx: PublicRegStage = 'idle'
let publicRegistrations = 0

// --- Invite state (single-use invite under maxActiveInvites = 1) ---
let creatorCanInvite = true
let creatorCanGrantRole = true
let invExists = false
let invUses = 0
let invMaxUses = 1
let invRevoked = false
let invExpired = false
let invGrantsRole = false

// --- Two accounts' email & public ID claims ---
let u1Email: EmailVal = 'none'
let u2Email: EmailVal = 'none'
let u1UrlId: PublicIdVal = 'id1'
let u1VanityId: PublicIdVal = 'none'
let u2UrlId: PublicIdVal = 'id2'
let u2VanityId: PublicIdVal = 'none'

// --- updateUser role mutation last-decision state ---
let lastUpdateHadRoleIds = false
let lastUpdateHadDelta = false
let lastUpdateAccepted = false

function coreInviteStatus(): InviteCoreStatus {
  if (!invExists) return 'none'
  if (invRevoked) return 'revoked'
  if (invUses >= invMaxUses) return 'used'
  if (invExpired) return 'expired'
  return 'active'
}

function isInvitePaused(): boolean {
  if (coreInviteStatus() !== 'active') return false
  return !creatorCanInvite || (invGrantsRole && !creatorCanGrantRole)
}

function activeInviteCount(): number {
  return coreInviteStatus() === 'active' ? 1 : 0
}

function normalizeEmail(e: EmailVal): string {
  return e.toLowerCase()
}

// --- Actions: Concurrent first-admin setup bootstrap ---

export function runSetup(caller: 'setup1' | 'setup2') {
  // Both callers acquire lockRoleChanges(tx) and check isSetupComplete(tx)
  if (setupComplete) return
  setupComplete = true
  setupWinners += 1
  if (caller === 'setup1') {
    u1Email = 'alice@x'
  } else {
    u1Email = 'bob@x'
  }
}

// --- Actions: Public registration vs admin closing registrations (BUGGY TOCTOU) ---

export function startPublicRegister() {
  if (!setupComplete || publicRegTx !== 'idle') return
  // Reads getConfig() BEFORE hashAccountPassword (outside lockRoleChanges)
  if (!registrationsEnabled) return
  publicRegTx = 'hashing'
}

export function adminCloseRegistrations() {
  if (!setupComplete || !registrationsEnabled) return
  // Takes lockRoleChanges(tx) and commits registrations.enabled = false
  registrationsEnabled = false
}

export function finishPublicRegister() {
  if (publicRegTx !== 'hashing') return
  publicRegTx = 'idle'
  // Re-reads registrations.enabled under lockRoleChanges(tx) and aborts (404) if closed.
  if (!registrationsEnabled) return
  if (publicRegistrations < 2) publicRegistrations += 1
}

// --- Actions: Invite creation, redemption, expiration, revocation, creator demotion ---

export function createInvite(grantsRole: boolean) {
  if (!setupComplete) return
  if (!creatorCanInvite) return
  if (grantsRole && !creatorCanGrantRole) return
  // Under lockRoleChanges: active invite count must be < maxActiveInvites (1)
  if (activeInviteCount() >= 1) return
  if (invExists) return // keep model compact: 1 invite slot lifecycle
  invExists = true
  invUses = 0
  invRevoked = false
  invExpired = false
  invGrantsRole = grantsRole
}

export function redeemInvite(emailAlreadyTaken: boolean) {
  if (!setupComplete || !invExists) return
  // Under lockRoleChanges + Invite FOR UPDATE
  if (coreInviteStatus() !== 'active') return
  if (isInvitePaused()) return
  // Duplicate email rolls back the entire transaction without spending a use
  if (emailAlreadyTaken) return
  invUses += 1
}

export function expireInvite() {
  if (!invExists || invExpired || invRevoked || invUses >= invMaxUses) return
  invExpired = true
}

// FIXED revokeInvite from lib/invites/service.ts:
// Preserves already-ended ('used', 'expired', 'revoked') terminal states while
// still allowing 'active' and 'paused' invites (both have coreInviteStatus === 'active') to be revoked.
export function revokeInvite() {
  if (!invExists) return
  if (coreInviteStatus() !== 'active') return
  invRevoked = true
}

export function toggleCreatorInviteAccess() {
  if (!setupComplete) return
  creatorCanInvite = !creatorCanInvite
}

export function toggleCreatorRoleGrantAccess() {
  if (!setupComplete) return
  creatorCanGrantRole = !creatorCanGrantRole
}

// --- Actions: Email & public ID claims ---

export function claimU2Email(candidate: 'alice@x' | 'ALICE@x' | 'bob@x') {
  if (!setupComplete) return
  // Under lockEmailAddress: case-insensitive check when emailEnabled
  if (
    u1Email !== 'none' &&
    (emailEnabled
      ? normalizeEmail(u1Email) === normalizeEmail(candidate)
      : u1Email === candidate)
  )
    return
  u2Email = candidate
}

export function claimVanityId(
  account: 'u1' | 'u2',
  candidate: 'id1' | 'id2' | 'admin'
) {
  if (!setupComplete) return
  // Reserved route names are refused
  if (candidate === 'admin') return
  // Under lockRoleChanges: assertPublicIdsFree checks urlId + vanityId across all accounts
  if (account === 'u1') {
    if (
      u1UrlId === candidate ||
      u2UrlId === candidate ||
      u2VanityId === candidate
    )
      return
    u1VanityId = candidate
  } else {
    if (
      u2UrlId === candidate ||
      u1UrlId === candidate ||
      u1VanityId === candidate
    )
      return
    u2VanityId = candidate
  }
}

// --- Action: updateUser rejects conflicting roleIds + addRoleIds/removeRoleIds ---

export function checkUpdateUserRolePayload(
  hasRoleIds: boolean,
  hasDelta: boolean
) {
  // lib/users/admin.ts:266 refuses sending both roleIds and addRoleIds/removeRoleIds
  lastUpdateHadRoleIds = hasRoleIds
  lastUpdateHadDelta = hasDelta
  lastUpdateAccepted = !(hasRoleIds && hasDelta)
}

// --- Invariants ---

/** Concurrent setup bootstrap produces at most one winning administrator. */
export function setupCreatesAtMostOneInitialAdmin(): boolean {
  return setupWinners <= 1 && (!setupComplete || setupWinners === 1)
}

/** Public registration without an invite never succeeds after registrations are closed.
 * @always
 */
export function noPublicRegisterWhenClosed(before: {
  publicRegistrations: number
  registrationsEnabled: boolean
}): boolean {
  return (
    publicRegistrations === before.publicRegistrations ||
    before.registrationsEnabled
  )
}

/** Invite redemptions never exceed maxUses and active invites stay within the limit. */
export function inviteUsesAndLimitSafe(): boolean {
  return invUses <= invMaxUses && activeInviteCount() <= 1
}

/** Paused invites are never redeemed.
 * @always
 */
export function noRedeemWhilePaused(before: {
  invExists: boolean
  invRevoked: boolean
  invUses: number
  invMaxUses: number
  invExpired: boolean
  creatorCanInvite: boolean
  creatorCanGrantRole: boolean
  invGrantsRole: boolean
}): boolean {
  if (invUses === before.invUses) return true
  const wasActive =
    before.invExists &&
    !before.invRevoked &&
    before.invUses < before.invMaxUses &&
    !before.invExpired
  const wasPaused =
    wasActive &&
    (!before.creatorCanInvite ||
      (before.invGrantsRole && !before.creatorCanGrantRole))
  return wasActive && !wasPaused
}

/** URL IDs and vanity IDs share one disjoint namespace and exclude reserved routes. */
export function publicIdNamespaceDisjoint(): boolean {
  if (u1UrlId === 'admin' || u2UrlId === 'admin') return false
  if (u1VanityId === 'admin' || u2VanityId === 'admin') return false
  if (u1UrlId === u2UrlId) return false
  if (
    u1VanityId !== 'none' &&
    (u1VanityId === u1UrlId || u1VanityId === u2UrlId)
  )
    return false
  if (
    u2VanityId !== 'none' &&
    (u2VanityId === u2UrlId || u2VanityId === u1UrlId)
  )
    return false
  if (u1VanityId !== 'none' && u1VanityId === u2VanityId) return false
  return true
}

/** While email is enabled, no two accounts claim the same mailbox in any letter case. */
export function caseInsensitiveEmailUnique(): boolean {
  if (!emailEnabled || u1Email === 'none' || u2Email === 'none') return true
  return normalizeEmail(u1Email) !== normalizeEmail(u2Email)
}

/** updateUser never accepts both roleIds and addRoleIds/removeRoleIds together. */
export function updateUserRejectsConflictingRoleModes(): boolean {
  return !(lastUpdateHadRoleIds && lastUpdateHadDelta && lastUpdateAccepted)
}

// --- Temporal action properties ---

/** Terminal invite states ('used', 'expired', 'revoked') are never overwritten.
 * @always
 */
export function terminalInviteStatusImmutable(before: {
  invExists: boolean
  invRevoked: boolean
  invUses: number
  invMaxUses: number
  invExpired: boolean
}): boolean {
  if (!before.invExists) return true
  if (before.invRevoked) return invRevoked
  if (before.invUses >= before.invMaxUses)
    return !invRevoked && invUses >= invMaxUses
  if (before.invExpired) return !invRevoked && invExpired
  return true
}

/** @always */
export function setupCompleteIrreversible(before: {
  setupComplete: boolean
}): boolean {
  return !before.setupComplete || setupComplete
}

/** @always */
export function inviteUsesMonotonic(before: { invUses: number }): boolean {
  return invUses >= before.invUses
}
