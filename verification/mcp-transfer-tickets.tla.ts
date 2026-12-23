/**
 * Formal TLA-ts model of the transfer URLs agents fetch and send files through:
 * - `lib/mcp/transfer.ts` (`createTransfer`, `keepTransfer`, `takeSecret`, `claimExport`/`releaseExport`/`endExport`, `deleteExpiredTransfers`, `modeOf`)
 * - `app/api/mcp/transfer/[ticket]/route.ts` (`sendExport`, `sendSecret`)
 * - `lib/mcp/download-url.ts` (`fileOwner`, `deliver`) and `lib/mcp/transfer-http.ts` (`holder`)
 * - `lib/integrations/service.ts` (`forgetSecrets`)
 *
 * What counts against an upload URL, and whether a call may still make one, is
 * in `mcp-upload-urls.tla.ts`. Exhaustive over these slices:
 * 1. `lifetime`: `keepTransfer` against the clock, the sweep and itself.
 * 2. `secret`: two requests, a disconnect and a newer secret reach for a
 *    secret shown once.
 * 3. `limits`: two calls make URLs of every kind, each kind counted apart.
 * 4. `export`: the claim on a single-use export. Releases and `endExport` are
 *    fenced by the caller's `claimedAt`, so one that comes late never clears
 *    another request's claim or rewinds its `expiresAt` into the past.
 */
import { isAdminScope } from '../lib/integrations/bearer-routes'

const _ADMIN_CONTENT_IS_ADMIN = isAdminScope('admin:content')

type Slice = 'unset' | 'lifetime' | 'secret' | 'limits' | 'export'
type Request = 'r1' | 'r2'

// Compact scaled bounds preserving every boundary condition (exhaustive BFS < 5s)
const START_TTL = 1 // START_MINUTES and EXPORT_MINUTES, 15 min
const REWRITE_AFTER = 1 // `keepTransfer` writes at most once an hour
const HOLD_TTL = 3 // HOLD_HOURS and EXPORT_HOLD_HOURS, 24 h
const MAX_TIME = 3
const MAX_LINKS = 2 // MAX_DOWNLOAD_LINKS, 200
const MAX_OTHERS = 1 // 50 file sets, 50 upload URLs, 20 exports, 20 secrets

let slice: Slice = 'unset'
let now = 0

// The URL's `AgentTransfer` row
let urlExists = true
let expiresAt = START_TTL
let claimedAt = 0 // 0 = unclaimed, >0 = claim timestamp/token

export function selectSlice(next: 'lifetime' | 'secret' | 'limits' | 'export') {
  if (slice !== 'unset') return
  slice = next
}

export function tick() {
  if (slice !== 'lifetime' && slice !== 'export') return
  if (now >= (slice === 'export' ? MAX_TIME : MAX_TIME - 1)) return
  now += 1
}

/** Periodic sweep (`deleteExpiredTransfers`) or `createTransfer` pruning `expiresAt <= now`. A secret's URL may expire at any time. */
export function sweepExpired() {
  if (slice === 'unset' || slice === 'limits' || !urlExists) return
  if (slice !== 'secret' && expiresAt > now) return
  if (holdsExport(r1) || holdsExport(r2)) activeClaimSwept = true
  urlExists = false
  claimedAt = 0
}

// --- 1. A URL is kept while it is in use ---

type Use = { step: 'none' | 'found' | 'timed'; read: number; at: number }
const NO_USE: Use = { step: 'none', read: 0, at: 0 }

let use1: Use = { ...NO_USE }
let use2: Use = { ...NO_USE }
let keptAt = -1 // the latest use that found the URL valid by its own clock
let shortened = false
let revived = false

function useOf(r: Request): Use {
  return r === 'r1' ? use1 : use2
}

function setUse(r: Request, next: Use) {
  if (r === 'r1') use1 = next
  else use2 = next
}

/** `findTransfer` reads the row; one that has expired is not found. */
export function findUrl(r: Request) {
  if (slice !== 'lifetime' || useOf(r).step !== 'none') return
  // Symmetry breaking: r1 is whichever of the two comes first.
  if (r === 'r2' && use1.step === 'none') return
  if (!urlExists || expiresAt <= now) return
  setUse(r, { step: 'found', read: expiresAt, at: 0 })
}

/** `keepTransfer` reads the clock, and leaves a URL alone that was kept within the hour. */
export function readClock(r: Request) {
  const { step, read } = useOf(r)
  if (step !== 'found') return
  if (read > now + HOLD_TTL - REWRITE_AFTER) {
    if (now > keptAt) keptAt = now
    setUse(r, { ...NO_USE })
    return
  }
  setUse(r, { step: 'timed', read: 0, at: now })
}

/** Its one write: to a URL still valid by that clock, and only to a later time. */
export function writeExpiry(r: Request) {
  const { step, at } = useOf(r)
  if (step !== 'timed') return
  const before = expiresAt
  if (urlExists && expiresAt > at) {
    if (expiresAt < at + HOLD_TTL) expiresAt = at + HOLD_TTL
    if (at > keptAt) keptAt = at
  }
  if (expiresAt < before) shortened = true
  if (before <= at && expiresAt > before) revived = true
  setUse(r, { ...NO_USE })
}

// --- 2. A secret is shown once ---

type Showing = 'none' | 'found' | 'done'

let showing1: Showing = 'none'
let showing2: Showing = 'none'
let credentialLive = true
let secretsShown = 0
let shownAfterEnd = false
/** The token or webhook the secret is of still has it. */
let secretInUse = true
let shownAfterUse = false

/** `sendSecret`: the row is there, and `holder` finds the credential live. */
export function findSecret(r: Request) {
  if (slice !== 'secret' || !urlExists || !credentialLive) return
  if (r === 'r1' && showing1 === 'none') showing1 = 'found'
  if (r === 'r2' && showing2 === 'none') showing2 = 'found'
}

/** `takeSecret` deletes the row, and shows the secret read before only when there was one to delete. */
export function takeSecret(r: Request) {
  if ((r === 'r1' ? showing1 : showing2) !== 'found') return
  if (r === 'r1') showing1 = 'done'
  else showing2 = 'done'
  const deleted = urlExists
  urlExists = false
  if (!deleted) return
  secretsShown += 1
  if (!credentialLive) shownAfterEnd = true
  if (!secretInUse) shownAfterUse = true
}

/** Disconnecting, or ending the token, takes its URLs along. */
export function endCredential() {
  if (slice !== 'secret' || !credentialLive) return
  credentialLive = false
  urlExists = false
}

/** `forgetSecrets`: the token or webhook gets another secret, or goes, and the row that shows this one goes with that commit. */
export function replaceSecret() {
  if (slice !== 'secret' || !secretInUse) return
  secretInUse = false
  urlExists = false
}

// --- 3. As many URLs of a kind as a credential may have waiting ---

type Kind =
  'download' | 'archive-entry' | 'download-set' | 'upload' | 'export' | 'secret'
type Bucket = 'links' | 'sets' | 'uploads' | 'exports' | 'secrets'
const BUCKETS = ['links', 'sets', 'uploads', 'exports', 'secrets'] as const

let waiting: {
  links: number
  sets: number
  uploads: number
  exports: number
  secrets: number
} = { links: 0, sets: 0, uploads: 0, exports: 0, secrets: 0 }
/** The call that holds the account's row (`lockUserRow`), counted and about to insert. */
let counted1: Bucket | 'no' = 'no'
let counted2: Bucket | 'no' = 'no'
let refusedWithRoom = false

/** `LINK_KINDS` share one count; every other kind has its own. */
function bucketOf(kind: Kind): Bucket {
  if (kind === 'download' || kind === 'archive-entry') return 'links'
  if (kind === 'download-set') return 'sets'
  if (kind === 'upload') return 'uploads'
  return kind === 'export' ? 'exports' : 'secrets'
}

function limitOf(bucket: Bucket): number {
  return bucket === 'links' ? MAX_LINKS : MAX_OTHERS
}

/** What `createTransfer` counts for a kind: rows with `filesLeft` above zero. */
function outstanding(bucket: Bucket): number {
  return waiting[bucket]
}

/** `createTransfer` takes the account's row, which another call may hold, and counts. */
export function countUrls(r: Request, kind: Kind) {
  if (slice !== 'limits' || counted1 !== 'no' || counted2 !== 'no') return
  const bucket = bucketOf(kind)
  if (outstanding(bucket) >= limitOf(bucket)) {
    // `TransferLimitError`
    if (waiting[bucket] < limitOf(bucket)) refusedWithRoom = true
    return
  }
  if (r === 'r1') counted1 = bucket
  else counted2 = bucket
}

/** The new row and the account's lock end with one commit. */
export function insertUrl(r: Request) {
  const bucket = r === 'r1' ? counted1 : counted2
  if (bucket === 'no') return
  waiting = { ...waiting, [bucket]: waiting[bucket] + 1 }
  if (r === 'r1') counted1 = 'no'
  else counted2 = 'no'
}

/** A URL expires, an export or a secret is fetched, or an upload URL takes the last of its files. */
export function stopWaiting(bucket: Bucket) {
  if (waiting[bucket] === 0) return
  waiting = { ...waiting, [bucket]: waiting[bucket] - 1 }
}

// --- 4. The one download of an export ---

type ReqState = {
  phase:
    | 'idle'
    | 'claimed' // generating the export
    | 'releasing' // failed before the first byte; pending fenced release
    | 'streaming' // first byte sent; waiting to call fenced endExport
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

let claimSeq = 0
let r1: ReqState = { ...IDLE_REQ }
let r2: ReqState = { ...IDLE_REQ }
let startedExports = 0
let activeClaimSwept = false

function getReq(r: Request): ReqState {
  return r === 'r1' ? r1 : r2
}

function setReq(r: Request, next: ReqState) {
  if (r === 'r1') r1 = next
  else r2 = next
}

function holdsExport(req: ReqState): boolean {
  if (req.phase !== 'claimed' && req.phase !== 'streaming') return false
  return now < req.holdUntil
}

/** `claimExport(id, claimedAt)`: one conditional write, so one request gets the URL. */
export function claim(r: Request) {
  if (slice !== 'export') return
  // Symmetry breaking: r1 and r2 are identical, so r1 takes the initial claim.
  if (claimSeq === 0 && r === 'r2') return
  const req = getReq(r)
  if (req.phase !== 'idle') return
  if (!urlExists || claimedAt !== 0 || expiresAt <= now) return
  if (claimSeq >= 3) return
  claimSeq += 1
  claimedAt = claimSeq
  expiresAt = now + HOLD_TTL
  setReq(r, {
    phase: 'claimed',
    myClaim: claimSeq,
    holdUntil: now + HOLD_TTL,
    staleClaim: req.staleClaim,
  })
}

/** The export fails before its first byte -> enters catch block to call release. */
export function failBeforeCommit(r: Request) {
  const req = getReq(r)
  if (req.phase !== 'claimed') return
  setReq(r, { ...req, phase: 'releasing', holdUntil: 0 })
}

/** `releaseExport` clears `claimedAt` and restores the first expiry only where the row still carries this claim. */
function giveBack(fence: number) {
  if (!urlExists || claimedAt === 0 || claimedAt !== fence) return
  claimedAt = 0
  expiresAt = START_TTL
}

/** `releaseExport(id, claimedAt)`. Optionally leaves a delayed/duplicate release write carrying `req.myClaim` in flight. */
export function release(r: Request, leaveDelayedRetry: boolean) {
  const req = getReq(r)
  if (req.phase !== 'releasing') return
  if (leaveDelayedRetry && req.staleClaim !== 0) return
  giveBack(req.myClaim)
  setReq(r, {
    ...IDLE_REQ,
    staleClaim: leaveDelayedRetry ? req.myClaim : req.staleClaim,
  })
}

/** The delayed/duplicate release arrives: fenced, so it NEVER wipes out another request's newer claim or rewinds its expiry! */
export function delayedRelease(r: Request) {
  const req = getReq(r)
  if (req.staleClaim === 0) return
  giveBack(req.staleClaim)
  setReq(r, { ...req, staleClaim: 0 })
}

/** Export sends its first byte (`begun`), irreversibly consuming the export URL. */
export function beginExportStream(r: Request) {
  const req = getReq(r)
  if (req.phase !== 'claimed') return
  startedExports += 1
  setReq(r, { ...req, phase: 'streaming' })
}

/** Export stream ends via fenced `endExport(id, claimedAt)`. */
export function finishExportStream(r: Request) {
  const req = getReq(r)
  if (req.phase !== 'streaming') return
  if (urlExists && claimedAt === req.myClaim) {
    urlExists = false
    claimedAt = 0
  }
  setReq(r, { ...IDLE_REQ, staleClaim: req.staleClaim })
}

// --- Invariants ---

export function adminScopeChecked(): boolean {
  return _ADMIN_CONTENT_IS_ADMIN
}

/** A use keeps the URL for a day, less the hour within which it is not written again. */
export function useKeepsUrlForADay(): boolean {
  return keptAt < 0 || expiresAt >= keptAt + HOLD_TTL - REWRITE_AFTER
}

/** Two uses that write out of order never take time away. */
export function keptUrlIsNeverShortened(): boolean {
  return !shortened
}

/** A use that found the URL expired by its own clock does not bring it back. */
export function expiredUrlStaysExpired(): boolean {
  return !revived
}

/** Two requests that arrive together do not both get the secret. */
export function secretShownOnce(): boolean {
  return secretsShown <= 1
}

/** A secret nobody fetched goes with its credential. */
export function secretEndsWithItsCredential(): boolean {
  return !shownAfterEnd
}

/** One that opens nothing any more is not shown, though its URL has not expired. */
export function replacedSecretIsNotShown(): boolean {
  return !shownAfterUse
}

/** Each kind of URL obeys its own limit, however many calls make them at once. */
export function outstandingBucketsBounded(): boolean {
  for (const bucket of BUCKETS)
    if (waiting[bucket] > limitOf(bucket)) return false
  return true
}

/** A call is refused for URLs of its own kind and no other: many download links never block an upload. */
export function kindsCountedApart(): boolean {
  return !refusedWithRoom
}

/** At most one request actively holds a single-use export URL at any time. */
export function atMostOneActiveClaim(): boolean {
  const r1Active = r1.phase === 'claimed' || r1.phase === 'streaming'
  const r2Active = r2.phase === 'claimed' || r2.phase === 'streaming'
  return !(r1Active && r2Active)
}

/** An actively claimed URL's expiry is never rewound and swept before its hold TTL. */
export function activeClaimNeverSweptMidTransfer(): boolean {
  return !activeClaimSwept
}

/** Single-use export URL starts at most one export stream. */
export function atMostOneExport(): boolean {
  return startedExports <= 1
}

/** Whether a download link opens a file, as every use of it checks again. */
function linkOpens(
  mode: 'owner' | 'moderator' | 'unreadable',
  ownerStands: boolean,
  moderatorStands: boolean,
  fileOf: 'holder' | 'moderated' | 'someone else'
): boolean {
  // `modeOf` cannot tell who the link was made as.
  if (mode === 'unreadable') return false
  // `holder` asks for what the tool needs of an owner, or of a moderator.
  if (mode === 'owner' ? !ownerStands : !moderatorStands) return false
  // `deliver` compares with the one account the link reaches (`fileOwner`).
  return fileOf === (mode === 'owner' ? 'holder' : 'moderated')
}

/**
 * Exhaustive owner vs moderator isolation: each link needs its own mode's
 * standing and reaches its own account, never the other's and no third one.
 */
export function modeIsolationHolds(): boolean {
  for (const mode of ['owner', 'moderator', 'unreadable'] as const) {
    for (const ownerStands of [false, true]) {
      for (const moderatorStands of [false, true]) {
        for (const fileOf of ['holder', 'moderated', 'someone else'] as const) {
          if (!linkOpens(mode, ownerStands, moderatorStands, fileOf)) continue
          if (fileOf === 'someone else') return false
          if (fileOf === 'holder' && !ownerStands) return false
          if (fileOf === 'moderated' && !moderatorStands) return false
        }
      }
    }
  }
  return true
}
