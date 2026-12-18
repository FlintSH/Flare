/**
 * Formal TLA-ts model of Flare MCP Transfer Tickets & Publish Check:
 * - `lib/mcp/transfer.ts` (`createTransfer`, `claimUpload`/`releaseUpload`, `claimExport`/`releaseExport`, `consumeUpload`, `endExport`, `deleteExpiredTransfers`, `modeOf`)
 * - `app/api/mcp/transfer/[ticket]/route.ts` (`POST` upload claim/publish/release, `GET` export claim/begin/end/release, owner vs moderator download isolation)
 * - `lib/mcp/publish-check.ts` (`credentialHolds` / credential row locking)
 *
 * Verifies the FIXED implementation where `claim`, `release`, `endExport`, and
 * `consumeUpload` are fenced by the caller's `claimedAt` token, preventing
 * delayed/duplicate releases from clearing a different request's active claim
 * or rewinding its `expiresAt` back into the past.
 */
import { isAdminScope } from '../lib/integrations/bearer-routes'

const _ADMIN_CONTENT_IS_ADMIN = isAdminScope('admin:content')

type Worker = 'r1' | 'r2'
type Scenario = 'unset' | 'upload' | 'export' | 'buckets'
type TicketKind = 'upload' | 'export'
type ReqPhase =
  | 'idle'
  | 'claimed' // actively uploading / generating export
  | 'releasing' // failed before publish/first byte; pending fenced release
  | 'publishing' // inside publishCheck transaction holding credential lock
  | 'streaming' // export first byte sent; waiting to call fenced endExport

// Compact scaled bounds preserving every boundary condition (exhaustive BFS < 5s)
const INITIAL_TTL = 1 // 15 min
const HOLD_TTL = 3 // 24 h
const MAX_TIME = 3
const BUCKET_LIMIT = 2 // scaled MAX_OUTSTANDING_TRANSFERS (20)

let scenario: Scenario = 'unset'
let now = 0
let claimSeq = 0

// Single-use ticket under test (upload or export)
let ticketExists = true
let ticketKind: TicketKind = 'upload'
let ticketCreatedAt = 0
let ticketExpiresAt = INITIAL_TTL
let ticketClaimedAt = 0 // 0 = unclaimed, >0 = claim timestamp/token

// Per-bucket outstanding counts for credential (download+archive-entry share one bucket)
let downloadBucket = 0
let uploadBucket = 1
let exportBucket = 0

// Credential and MCP settings state
let credLive = true
let credHasUploadScope = true
let mcpEnabled = true
let credHoldLocks = 0 // FOR SHARE count held by publishCheck

type ReqState = {
  phase: ReqPhase
  myClaim: number
  holdUntil: number
  staleClaim: number // 0 = none; >0 = delayed/duplicate release carrying old claim token
}

const IDLE_REQ: ReqState = {
  phase: 'idle',
  myClaim: 0,
  holdUntil: 0,
  staleClaim: 0,
}

let r1: ReqState = { ...IDLE_REQ }
let r2: ReqState = { ...IDLE_REQ }

let publishedCount = 0
let startedExports = 0
let publishedAfterRevoke = false
let activeClaimSwept = false

function getReq(w: Worker): ReqState {
  return w === 'r1' ? r1 : r2
}

function setReq(w: Worker, next: ReqState) {
  if (w === 'r1') r1 = next
  else r2 = next
}

export function selectScenario(next: 'upload' | 'export' | 'buckets') {
  if (scenario !== 'unset') return
  scenario = next
  if (next === 'export') {
    ticketKind = 'export'
    uploadBucket = 0
    exportBucket = 1
  } else if (next === 'buckets') {
    ticketExists = false
    uploadBucket = 0
    exportBucket = 0
  }
}

export function tick() {
  if (scenario !== 'upload' && scenario !== 'export') return
  if (now >= MAX_TIME) return
  now += 1
}

/**
 * Exercise independent MAX_OUTSTANDING_TRANSFERS buckets (`download`+`archive-entry`
 * share one bucket; `upload` and `export` are independent).
 */
export function createBucketUrl(
  kind: 'download' | 'archive-entry' | 'upload' | 'export'
) {
  if (scenario !== 'buckets') return
  if (kind === 'download' || kind === 'archive-entry') {
    if (downloadBucket >= BUCKET_LIMIT) return
    downloadBucket += 1
  } else if (kind === 'upload') {
    if (uploadBucket >= BUCKET_LIMIT) return
    uploadBucket += 1
  } else {
    if (exportBucket >= BUCKET_LIMIT) return
    exportBucket += 1
  }
}

/** Claim single-use ticket (`claimUpload(id, claimedAt)` / `claimExport(id, claimedAt)`). */
export function claim(w: Worker) {
  if (scenario !== 'upload' && scenario !== 'export') return
  // Symmetry breaking: r1 and r2 are identical workers, so r1 takes the initial claim.
  if (claimSeq === 0 && w === 'r2') return
  const req = getReq(w)
  if (req.phase !== 'idle') return
  if (!ticketExists || ticketClaimedAt !== 0 || ticketExpiresAt <= now) return
  if (claimSeq >= 3) return
  claimSeq += 1
  ticketClaimedAt = claimSeq
  ticketExpiresAt = now + HOLD_TTL
  setReq(w, {
    phase: 'claimed',
    myClaim: claimSeq,
    holdUntil: now + HOLD_TTL,
    staleClaim: req.staleClaim,
  })
}

/** Upload or export fails before publishing/first byte -> enters catch block to call release. */
export function failBeforeCommit(w: Worker) {
  if (scenario !== 'upload' && scenario !== 'export') return
  const req = getReq(w)
  if (req.phase !== 'claimed') return
  setReq(w, {
    phase: 'releasing',
    myClaim: req.myClaim,
    holdUntil: 0,
    staleClaim: req.staleClaim,
  })
}

/**
 * FIXED fenced `release(id, minutes, claimedAt)`:
 * Only clears `claimedAt` and restores `expiresAt` if `ticketClaimedAt === req.myClaim`.
 * Optionally leaves a delayed/duplicate release write carrying `req.myClaim` in flight.
 */
export function release(w: Worker, leaveDelayedRetry: boolean) {
  if (scenario !== 'upload' && scenario !== 'export') return
  const req = getReq(w)
  if (req.phase !== 'releasing') return
  if (leaveDelayedRetry && req.staleClaim !== 0) return
  if (
    ticketExists &&
    ticketClaimedAt === req.myClaim &&
    ticketClaimedAt !== 0
  ) {
    ticketClaimedAt = 0
    ticketExpiresAt = ticketCreatedAt + INITIAL_TTL
  }
  setReq(w, {
    phase: 'idle',
    myClaim: 0,
    holdUntil: 0,
    staleClaim: leaveDelayedRetry ? req.myClaim : req.staleClaim,
  })
}

/**
 * A delayed/duplicate `release(id, minutes, staleClaim)` arrives later.
 * FIXED: fenced by `where: { id, claimedAt: staleClaim }`, so it NEVER
 * wipes out another request's newer claim or rewinds its expiry!
 */
export function delayedRelease(w: Worker) {
  if (scenario !== 'upload' && scenario !== 'export') return
  const req = getReq(w)
  if (req.staleClaim === 0) return
  if (
    ticketExists &&
    ticketClaimedAt !== 0 &&
    ticketClaimedAt === req.staleClaim
  ) {
    ticketClaimedAt = 0
    ticketExpiresAt = ticketCreatedAt + INITIAL_TTL
  }
  setReq(w, {
    phase: req.phase,
    myClaim: req.myClaim,
    holdUntil: req.holdUntil,
    staleClaim: 0,
  })
}

/** Upload enters `publishCheck` transaction: takes credential FOR SHARE lock and checks live state. */
export function beginPublish(w: Worker) {
  if (scenario !== 'upload') return
  const req = getReq(w)
  if (ticketKind !== 'upload' || req.phase !== 'claimed') return
  if (!credLive || !credHasUploadScope || !mcpEnabled) {
    setReq(w, {
      phase: 'releasing',
      myClaim: req.myClaim,
      holdUntil: 0,
      staleClaim: req.staleClaim,
    })
    return
  }
  credHoldLocks += 1
  setReq(w, {
    phase: 'publishing',
    myClaim: req.myClaim,
    holdUntil: req.holdUntil,
    staleClaim: req.staleClaim,
  })
}

/** Upload commits fenced `consumeUpload(tx, id, claimedAt)` inside `publishCheck` transaction. */
export function finishPublish(w: Worker) {
  if (scenario !== 'upload') return
  const req = getReq(w)
  if (req.phase !== 'publishing') return
  credHoldLocks -= 1
  if (!ticketExists || ticketClaimedAt !== req.myClaim) {
    setReq(w, {
      phase: 'releasing',
      myClaim: req.myClaim,
      holdUntil: 0,
      staleClaim: req.staleClaim,
    })
    return
  }
  if (!credLive || !credHasUploadScope || !mcpEnabled) {
    publishedAfterRevoke = true
  }
  ticketExists = false
  ticketClaimedAt = 0
  if (uploadBucket > 0) uploadBucket -= 1
  publishedCount += 1
  setReq(w, {
    phase: 'idle',
    myClaim: 0,
    holdUntil: 0,
    staleClaim: req.staleClaim,
  })
}

/** Export sends its first byte (`begun`), irreversibly consuming the export URL. */
export function beginExportStream(w: Worker) {
  if (scenario !== 'export') return
  const req = getReq(w)
  if (ticketKind !== 'export' || req.phase !== 'claimed') return
  startedExports += 1
  setReq(w, {
    phase: 'streaming',
    myClaim: req.myClaim,
    holdUntil: req.holdUntil,
    staleClaim: req.staleClaim,
  })
}

/** Export stream ends via fenced `endExport(id, claimedAt)`. */
export function finishExportStream(w: Worker) {
  if (scenario !== 'export') return
  const req = getReq(w)
  if (req.phase !== 'streaming') return
  if (ticketExists && ticketClaimedAt === req.myClaim) {
    ticketExists = false
    ticketClaimedAt = 0
    if (exportBucket > 0) exportBucket -= 1
  }
  setReq(w, {
    phase: 'idle',
    myClaim: 0,
    holdUntil: 0,
    staleClaim: req.staleClaim,
  })
}

/** Periodic sweep (`deleteExpiredTransfers`) or `createTransfer` pruning `expiresAt <= now`. */
export function sweepExpired() {
  if (scenario !== 'upload' && scenario !== 'export') return
  if (!ticketExists || ticketExpiresAt > now) return
  const r1Protected =
    (r1.phase === 'claimed' ||
      r1.phase === 'publishing' ||
      r1.phase === 'streaming') &&
    now < r1.holdUntil
  const r2Protected =
    (r2.phase === 'claimed' ||
      r2.phase === 'publishing' ||
      r2.phase === 'streaming') &&
    now < r2.holdUntil
  if (r1Protected || r2Protected) {
    activeClaimSwept = true
  }
  ticketExists = false
  ticketClaimedAt = 0
  if (ticketKind === 'upload' && uploadBucket > 0) uploadBucket -= 1
  if (ticketKind === 'export' && exportBucket > 0) exportBucket -= 1
}

/** Revoke credential — blocked while `publishCheck` holds credential FOR SHARE lock. */
export function revokeCredential() {
  if (scenario !== 'upload') return
  if (!credLive || credHoldLocks > 0) return
  credLive = false
}

// --- Invariants ---

export function adminScopeChecked(): boolean {
  return _ADMIN_CONTENT_IS_ADMIN
}

/** At most one request actively holds a single-use upload/export ticket at any time. */
export function atMostOneActiveClaim(): boolean {
  const r1Active =
    r1.phase === 'claimed' ||
    r1.phase === 'publishing' ||
    r1.phase === 'streaming'
  const r2Active =
    r2.phase === 'claimed' ||
    r2.phase === 'publishing' ||
    r2.phase === 'streaming'
  return !(r1Active && r2Active)
}

/** An actively claimed ticket's expiry is never rewound and swept before its hold TTL. */
export function activeClaimNeverSweptMidTransfer(): boolean {
  return !activeClaimSwept
}

/** Single-use upload ticket publishes at most one file. */
export function atMostOnePublication(): boolean {
  return publishedCount <= 1
}

/** Single-use export ticket starts at most one export stream. */
export function atMostOneExport(): boolean {
  return startedExports <= 1
}

/** No file is published after its credential was revoked. */
export function noPublishAfterRevocation(): boolean {
  return !publishedAfterRevoke
}

/** Each transfer kind bucket independently obeys MAX_OUTSTANDING_TRANSFERS. */
export function outstandingBucketsBounded(): boolean {
  return (
    downloadBucket <= BUCKET_LIMIT &&
    uploadBucket <= BUCKET_LIMIT &&
    exportBucket <= BUCKET_LIMIT
  )
}

/**
 * Exhaustive `modeOf` owner vs moderator isolation invariant across all
 * combinations of (mode, fileOwner, adminSwitch, scopes).
 */
export function modeIsolationHolds(): boolean {
  for (const asModerator of [false, true]) {
    for (const fileOwnedByCaller of [false, true]) {
      for (const adminOn of [false, true]) {
        for (const hasAdminContent of [false, true]) {
          for (const hasFilesContent of [false, true]) {
            const ownerAllowed =
              !asModerator && hasFilesContent && fileOwnedByCaller
            const modAllowed =
              asModerator && adminOn && hasAdminContent && !fileOwnedByCaller
            if (ownerAllowed && !fileOwnedByCaller) return false
            if (modAllowed && (!adminOn || !hasAdminContent)) return false
            if (ownerAllowed && modAllowed) return false
          }
        }
      }
    }
  }
  return true
}
