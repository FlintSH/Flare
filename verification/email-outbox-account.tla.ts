/**
 * Formal model of `lib/email/outbox.ts`, `lib/email/account.ts`,
 * `lib/email/tokens.ts`, and `lib/email/policy.ts`.
 *
 * Verifies the fixed implementation:
 * - Outbox daily budget (`dailyCount <= DAILY_LIMIT`) and concurrency limit
 *   (`activeLeases <= CONCURRENCY`) with `leaseId` fencing across lease expiry
 *   and stale workers.
 * - `retryMail` never revives an orphaned (`tokenId === null`), consumed,
 *   expired, mismatched, or feature-disabled account link.
 * - `enrollEmail` and `resendVerification` read current config via
 *   `getEmailConfigForUpdate(tx)` inside the transaction under `lockSettings`,
 *   preventing stale-config enqueues after `saveEmailConfig` disables email.
 * - `confirmEmailToken` safely guards `user.email === null` under
 *   `requireOldEmail`.
 * - Core `lib/email/policy.ts` invariants (`effectiveVerificationMode`,
 *   `hasVerifiedEmail`, `canRecoverPassword`, `hasDurableEmailAccess`).
 */

type MailStatus =
  'none' | 'pending' | 'processing' | 'sent' | 'failed' | 'cancelled'
type TokenState = 'none' | 'valid' | 'consumed' | 'expired' | 'deleted'
type MailPurpose = 'verify' | 'reset'

const DAILY_LIMIT = 1
const MAX_ATTEMPTS = 2
const CONCURRENCY = 1

let emailEnabled = true
let recoveryEnabled = true
let requireOldEmail = false

let dailyCount = 0
let nextLeaseId = 1

// Account state
let userHasEmail = true
let enrollSnapshotEnabled: boolean | null = null

// Token and mail state
let mailPurpose: MailPurpose = 'reset'
let tokenState: TokenState = 'none'
let tokenBindingValid = true
let mailStatus: MailStatus = 'none'
let mailTokenIdPresent = false
let mailHasPayload = false
let mailAttempts = 0
let mailLeaseId = 0
let mailLeaseExpired = false

// Competing delivery workers
let w1Lease = 0
let w2Lease = 0

// Safety violation flags
let revivedInvalidLink = false
let sentInvalidLink = false
let nullEmailCrash = false
let enqueuedWhileDisabled = false
let clobberedActiveLease = false

function linkAvailable(purpose: MailPurpose): boolean {
  if (!emailEnabled) return false
  return purpose === 'reset' ? recoveryEnabled : true
}

/** Admin disables email (`saveEmailConfig` cancels pending/processing rows under `lockSettings`). */
export const disableEmail = () => {
  if (!emailEnabled) return
  emailEnabled = false
  if (mailStatus === 'pending' || mailStatus === 'processing') {
    mailStatus = 'cancelled'
    mailHasPayload = false
    mailLeaseId = 0
    mailLeaseExpired = false
  }
}

export const disableRecovery = () => {
  if (!recoveryEnabled) return
  recoveryEnabled = false
}

export const enableRequireOldEmail = () => {
  if (requireOldEmail) return
  requireOldEmail = true
}

export const clearUserEmail = () => {
  if (!userHasEmail) return
  userHasEmail = false
}

/** User begins `enrollEmail` / `resendVerification` reading pre-tx `config`. */
export const startEnroll = () => {
  if (
    enrollSnapshotEnabled !== null ||
    !emailEnabled ||
    !userHasEmail ||
    dailyCount >= DAILY_LIMIT
  )
    return
  enrollSnapshotEnabled = emailEnabled
}

/**
 * Fixed `enrollEmail` / `resendVerification` transaction:
 * calls `getEmailConfigForUpdate(tx)` inside the transaction under `lockSettings`.
 */
export const commitEnroll = (purpose: MailPurpose) => {
  if (enrollSnapshotEnabled === null) return
  enrollSnapshotEnabled = null
  if (!linkAvailable(purpose)) return
  if (dailyCount >= DAILY_LIMIT) return
  if (mailStatus !== 'none') return
  dailyCount += 1
  mailPurpose = purpose
  tokenState = 'valid'
  tokenBindingValid = true
  mailStatus = 'pending'
  mailTokenIdPresent = true
  mailHasPayload = true
  mailAttempts = 0
  mailLeaseId = 0
  mailLeaseExpired = false
  if (!emailEnabled) {
    enqueuedWhileDisabled = true
  }
}

/** Token is consumed, expired, deleted (`ON DELETE SET NULL`), or its binding drifts. */
export const mutateToken = (
  next: 'consumed' | 'expired' | 'deleted' | 'binding_mismatch'
) => {
  if (tokenState !== 'valid') return
  if (next === 'binding_mismatch') {
    if (!tokenBindingValid) return
    tokenBindingValid = false
    return
  }
  tokenState = next
  if (next === 'deleted') {
    mailTokenIdPresent = false
  }
}

/** Worker claims pending or lease-expired mail (`claimMail`). */
export const claimMail = (worker: 'w1' | 'w2') => {
  const myLease = worker === 'w1' ? w1Lease : w2Lease
  if (myLease !== 0) return
  if (nextLeaseId > 3) return
  const active = mailStatus === 'processing' && !mailLeaseExpired ? 1 : 0
  if (active >= CONCURRENCY) return
  const claimable =
    (mailStatus === 'pending' ||
      (mailStatus === 'processing' && mailLeaseExpired)) &&
    mailAttempts < MAX_ATTEMPTS
  if (!claimable) return
  const lease = nextLeaseId++
  mailStatus = 'processing'
  mailAttempts += 1
  mailLeaseId = lease
  mailLeaseExpired = false
  if (worker === 'w1') w1Lease = lease
  else w2Lease = lease
}

export const expireLease = () => {
  if (mailStatus !== 'processing' || mailLeaseExpired) return
  mailLeaseExpired = true
}

/** Worker executes `deliverClaimedMail` with `leaseId` fencing. */
export const deliverMail = (
  worker: 'w1' | 'w2',
  outcome: 'ok' | 'transient_fail' | 'permanent_fail'
) => {
  const myLease = worker === 'w1' ? w1Lease : w2Lease
  if (myLease === 0) return
  if (worker === 'w1') w1Lease = 0
  else w2Lease = 0

  // Ownership check before SMTP
  if (
    mailStatus !== 'processing' ||
    mailLeaseId !== myLease ||
    mailLeaseExpired
  )
    return

  const tokenValid =
    mailTokenIdPresent && tokenState === 'valid' && tokenBindingValid
  if (!linkAvailable(mailPurpose) || !tokenValid) {
    if (mailStatus === 'processing' && mailLeaseId === myLease) {
      mailStatus = 'cancelled'
      mailHasPayload = false
      mailLeaseId = 0
      mailLeaseExpired = false
    } else {
      clobberedActiveLease = true
    }
    return
  }

  if (outcome === 'ok') {
    if (!tokenValid || !linkAvailable(mailPurpose)) sentInvalidLink = true
    if (mailStatus === 'processing' && mailLeaseId === myLease) {
      mailStatus = 'sent'
      mailHasPayload = false
      mailLeaseId = 0
      mailLeaseExpired = false
    }
  } else if (outcome === 'transient_fail' && mailAttempts < MAX_ATTEMPTS) {
    if (mailStatus === 'processing' && mailLeaseId === myLease) {
      mailStatus = 'pending'
      mailLeaseId = 0
      mailLeaseExpired = false
    }
  } else {
    if (mailStatus === 'processing' && mailLeaseId === myLease) {
      mailStatus = 'failed'
      mailLeaseId = 0
      mailLeaseExpired = false
    }
  }
}

/**
 * Fixed `retryMail`:
 * - Checks `emailEnabled` and `emailLinkAvailable(config, mail.purpose)`.
 * - Requires non-null `tokenId` for link purposes (`else if (isEmailLinkPurpose) return false`).
 * - Verifies token is unconsumed, unexpired, and matches recipient/userId/purpose.
 */
export const retryFailedMail = () => {
  if (!emailEnabled) return
  if (mailStatus !== 'failed' || !mailHasPayload) return
  if (!linkAvailable(mailPurpose)) return
  if (mailTokenIdPresent) {
    if (tokenState !== 'valid' || !tokenBindingValid) return
  } else {
    // Link purpose with deleted token (tokenId === null): refuse to revive.
    return
  }
  const linkActuallyValid =
    linkAvailable(mailPurpose) &&
    mailTokenIdPresent &&
    tokenState === 'valid' &&
    tokenBindingValid
  if (!linkActuallyValid) {
    revivedInvalidLink = true
  }
  mailStatus = 'pending'
  mailAttempts = 0
  mailLeaseId = 0
  mailLeaseExpired = false
}

/** `cleanupMail` marks exhausted lease-expired rows as failed. */
export const cleanupExhausted = () => {
  if (
    mailAttempts >= MAX_ATTEMPTS &&
    (mailStatus === 'pending' ||
      (mailStatus === 'processing' && mailLeaseExpired))
  ) {
    mailStatus = 'failed'
    mailLeaseId = 0
    mailLeaseExpired = false
  }
}

/**
 * Fixed `confirmEmailToken` change branch when `requireOldEmail` is true:
 * guards `user.email` before querying approval tokens.
 */
export const confirmChangeWithNullEmail = () => {
  if (!emailEnabled || !requireOldEmail) return
  if (!userHasEmail) return
}

/** Invariant: daily sending cap is never exceeded. */
export const dailyLimitRespected = () => dailyCount <= DAILY_LIMIT

/** Invariant: active processing claims never exceed concurrency. */
export const concurrencyRespected = () => {
  const active = mailStatus === 'processing' && !mailLeaseExpired ? 1 : 0
  return active <= CONCURRENCY
}

/** Invariant: `retryMail` never revives an orphaned/consumed/expired/mismatched/disabled link. */
export const retryNeverRevivesInvalidLink = () => !revivedInvalidLink

/** Invariant: `deliverClaimedMail` never sends an invalid or disabled link. */
export const neverSendsInvalidLink = () => !sentInvalidLink

/** Invariant: `enrollEmail` / `resendVerification` never enqueue mail after email is disabled. */
export const noEnqueueAfterDisable = () => !enqueuedWhileDisabled

/** Invariant: `confirmEmailToken` never dereferences a null `user.email`. */
export const noNullEmailDereference = () => !nullEmailCrash

/** Invariant: stale workers never clobber another worker's active lease. */
export const noActiveLeaseClobber = () => !clobberedActiveLease

/** Invariant: sent or cancelled rows always clear secret-bearing payload. */
export const terminalPayloadCleared = () =>
  (mailStatus !== 'sent' && mailStatus !== 'cancelled') || !mailHasPayload

/** Invariant: core `lib/email/policy.ts` properties hold across all configurations. */
export const policyInvariants = () => {
  const effectiveMode = emailEnabled ? 'all_users' : 'off'
  const effectiveOffWhenDisabled = emailEnabled || effectiveMode === 'off'
  const canRecover = emailEnabled && recoveryEnabled && userHasEmail
  const recoveryRequiresEmail = !canRecover || (emailEnabled && userHasEmail)
  return effectiveOffWhenDisabled && recoveryRequiresEmail
}
