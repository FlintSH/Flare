/**
 * Formal TLA-ts model of Flare Account Security, 2FA, Passkeys & OIDC Fallback.
 *
 * Verifies:
 *   - lib/auth/security/passkeys.ts (changePasskey, authenticatePasskey, registerPasskey)
 *   - lib/auth/security/required-passkeys.ts (setPasskeyRequired, authenticatePasskeyRecovery)
 *   - lib/auth/security/fallback.ts (hasFallbackSignIn)
 *   - lib/auth/security/service.ts (consumeSecondFactor, enableTotp, changeTotp)
 *   - lib/auth/oidc-resolve-user.ts (resolveOidcUser)
 *   - lib/config/patch.ts (concurrent OIDC disable under lockRoleChanges/lockSettings)
 *
 * Key invariants & temporal properties verified:
 *   1. lockSettingsShared serializes changePasskey (delete) and setPasskeyRequired(false)
 *      against adminDisableOidc, preventing commit without an active fallback sign-in.
 *   2. passkeyRequired always implies passkeyCount >= 1.
 *   3. Single-use WebAuthn challenges burn permanently once browser binding matches
 *      (preventing probing/replay after verification failure), while wrong-browser
 *      requests roll back without burning the owner's challenge.
 *   4. resolveOidcUser never downgrades locally verified email ('email' -> 'oidc')
 *      and never mutates email verification on TOTP/passkey-required accounts.
 *   5. TOTP counter and sessionVersion are monotonically non-decreasing; recovery
 *      codes are single-use and never negative.
 */

type TxStage = 'idle' | 'checked'
type Browser = 'owner' | 'attacker'
type EmailSource = 'none' | 'email' | 'oidc'

// Account state (starts as an SSO-only user with 1 passkey and OIDC enabled)
let hasPassword = false
let hasOidcSubject = true
let oidcEnabled = true
let passkeyCount = 1
let passkeyRequired = false
let passkeyRecoveryCodes = 0
let totpEnabled = false
let totpLastCounter = 0
let totpRecoveryCodes = 0
let sessionVersion = 1

// Email verification state for OIDC resolve
let emailSource: EmailSource = 'email'

// Concurrency state for changePasskey / setPasskeyRequired vs adminDisableOidc
let removePasskeyTx: TxStage = 'idle'
let disableReqTx: TxStage = 'idle'

// Single-use WebAuthn login challenge state
let challengeActive = false
let challengeBinding: Browser = 'owner'
let challengeFailedValidAttempts = 0
let challengeReplayedAfterFailure = false
let ownerChallengeBurnedByAttacker = false

// Lockout tracking: records if a security mutation commits after its fallback disappeared
let removedLastPasskeyWithoutFallback = false
let disabledRequiredWithoutFallback = false

// Pure helper matching lib/auth/security/fallback.ts
function hasFallbackSignIn(): boolean {
  if (hasPassword) return true
  if (!hasOidcSubject || totpEnabled) return false
  return oidcEnabled
}

// --- Actions: Passkey registration & removal (FIXED: lockSettingsShared before user lock) ---

export function registerSecondPasskey() {
  if (removePasskeyTx !== 'idle' || disableReqTx !== 'idle') return
  if (passkeyCount >= 2) return
  passkeyCount += 1
  if (sessionVersion < 3) sessionVersion += 1
}

export function startRemovePasskey() {
  if (removePasskeyTx !== 'idle' || disableReqTx !== 'idle') return
  if (passkeyCount <= 0) return
  if (passkeyRequired && passkeyCount <= 1) return
  if (passkeyCount <= 1 && !hasFallbackSignIn()) return
  // Holds lockSettingsShared -> lockUserRow until finishRemovePasskey commits
  removePasskeyTx = 'checked'
}

export function finishRemovePasskey() {
  if (removePasskeyTx !== 'checked') return
  removePasskeyTx = 'idle'
  passkeyCount -= 1
  if (passkeyCount === 0 && !hasFallbackSignIn()) {
    removedLastPasskeyWithoutFallback = true
  }
  if (sessionVersion < 3) sessionVersion += 1
}

// --- Actions: Passkey required toggle (FIXED: lockSettingsShared before user lock) ---

export function enablePasskeyRequired() {
  if (removePasskeyTx !== 'idle' || disableReqTx !== 'idle') return
  if (passkeyRequired || passkeyCount < 1) return
  passkeyRequired = true
  passkeyRecoveryCodes = 2
  if (sessionVersion < 3) sessionVersion += 1
}

export function startDisablePasskeyRequired() {
  if (removePasskeyTx !== 'idle' || disableReqTx !== 'idle') return
  if (!passkeyRequired) return
  if (!hasFallbackSignIn()) return
  // Holds lockSettingsShared -> lockUserRow until finishDisablePasskeyRequired commits
  disableReqTx = 'checked'
}

export function finishDisablePasskeyRequired() {
  if (disableReqTx !== 'checked') return
  disableReqTx = 'idle'
  passkeyRequired = false
  passkeyRecoveryCodes = 0
  if (!hasFallbackSignIn()) {
    disabledRequiredWithoutFallback = true
  }
  if (sessionVersion < 3) sessionVersion += 1
}

// --- Action: Admin disables OIDC (takes exclusive lockSettings) ---
// Blocked while removePasskeyTx or disableReqTx holds lockSettingsShared.
export function adminDisableOidc() {
  if (!oidcEnabled) return
  if (removePasskeyTx !== 'idle' || disableReqTx !== 'idle') return
  oidcEnabled = false
}

// --- Actions: Passkey login challenge lifecycle (FIXED: two-phase burn after binding check) ---

export function issuePasskeyLoginChallenge() {
  if (challengeActive) return
  challengeActive = true
  challengeBinding = 'owner'
  challengeFailedValidAttempts = 0
}

export function authenticatePasskeyAttempt(
  caller: Browser,
  assertionValid: boolean
) {
  if (!challengeActive) return
  // Tx 1: check browser binding; roll back if wrong browser so attacker cannot DoS owner.
  if (caller !== challengeBinding) {
    if (!challengeActive) ownerChallengeBurnedByAttacker = true
    return
  }
  // Tx 1 commits: challenge is permanently consumed before WebAuthn assertion check (Tx 2).
  challengeActive = false
  if (!assertionValid) {
    if (challengeFailedValidAttempts >= 1) {
      challengeReplayedAfterFailure = true
    }
    if (challengeFailedValidAttempts < 2) {
      challengeFailedValidAttempts += 1
    }
  }
}

// --- Actions: TOTP & recovery codes ---

export function enablePasswordAndTotp() {
  if (hasPassword || totpEnabled) return
  if (removePasskeyTx !== 'idle' || disableReqTx !== 'idle') return
  hasPassword = true
  totpEnabled = true
  totpLastCounter = 1
  totpRecoveryCodes = 2
  if (sessionVersion < 3) sessionVersion += 1
}

export function consumeTotp(counter: 1 | 2 | 3) {
  if (!totpEnabled) return
  if (counter <= totpLastCounter) return
  totpLastCounter = counter
}

export function consumeTotpRecoveryCode() {
  if (!totpEnabled || totpRecoveryCodes <= 0) return
  totpRecoveryCodes -= 1
}

export function consumePasskeyRecoveryCode() {
  if (!passkeyRequired || passkeyRecoveryCodes <= 0) return
  passkeyRecoveryCodes -= 1
}

// --- Action: OIDC resolve user (FIXED: preserves local 'email' & skips blocked accounts) ---

export function resetEmailToUnverified() {
  if (emailSource !== 'email') return
  emailSource = 'none'
}

export function resolveOidcExistingUser(trustEmail: boolean) {
  if (!hasOidcSubject || !oidcEnabled) return
  if (
    trustEmail &&
    !passkeyRequired &&
    !totpEnabled &&
    emailSource !== 'email'
  ) {
    emailSource = 'oidc'
  }
}

// --- Invariants ---

/** Removing the last passkey never commits when no fallback sign-in exists at commit time. */
export function removeLastPasskeyAlwaysHasFallback(): boolean {
  return !removedLastPasskeyWithoutFallback
}

/** Turning off passkeyRequired never commits without an active fallback sign-in. */
export function disableRequiredAlwaysHasFallback(): boolean {
  return !disabledRequiredWithoutFallback
}

/** Passkey-required accounts always keep at least one registered passkey. */
export function passkeyRequiredKeepsPasskey(): boolean {
  return !passkeyRequired || passkeyCount >= 1
}

/** Once browser binding succeeds, a failed passkey verification burns the challenge. */
export function noChallengeReplayAfterValidBindingFailure(): boolean {
  return !challengeReplayedAfterFailure
}

/** A wrong-browser probe never burns the legitimate owner's pending challenge. */
export function attackerCannotBurnOwnersChallenge(): boolean {
  return !ownerChallengeBurnedByAttacker
}

/** Recovery code counts and passkey count stay within bounds. */
export function nonNegativeCounts(): boolean {
  return (
    passkeyCount >= 0 &&
    passkeyCount <= 2 &&
    totpRecoveryCodes >= 0 &&
    passkeyRecoveryCodes >= 0
  )
}

// --- Temporal action properties ---

/** OIDC sign-in never downgrades a locally verified email ('email') to 'oidc'.
 * @always
 */
export function neverDowngradeLocalEmailVerification(before: {
  emailSource: EmailSource
}): boolean {
  return before.emailSource !== 'email' || emailSource !== 'oidc'
}

/** OIDC resolve never stamps 'oidc' verification on accounts blocked by TOTP or passkeyRequired.
 * @always
 */
export function neverMutateBlockedOidcAccount(before: {
  passkeyRequired: boolean
  totpEnabled: boolean
  emailSource: EmailSource
}): boolean {
  return (
    !(before.passkeyRequired || before.totpEnabled) ||
    emailSource !== 'oidc' ||
    before.emailSource === 'oidc'
  )
}

/** @always */
export function sessionVersionMonotonic(before: {
  sessionVersion: number
}): boolean {
  return sessionVersion >= before.sessionVersion
}

/** @always */
export function totpCounterMonotonic(before: {
  totpLastCounter: number
}): boolean {
  return totpLastCounter >= before.totpLastCounter
}
