/**
 * Formal TLA-ts model of what counts against an MCP upload URL:
 * - `lib/mcp/transfer.ts` (`createUploadUrl`, `startUpload`, `takeUpload`/`recordUpload`, `storedUpload`, `deleteExpiredTransfers`)
 * - `lib/mcp/upload-url.ts` (`publishing`, `continueParts`) and `lib/mcp/publish-check.ts` (`credentialHolds`, `stillSignedIn`)
 * - `lib/oauth/connections.ts` (`revokeConnection`) and `lib/integrations/service.ts` (`endTokenTransfers`), which end a credential and its URLs, and `rotateToken` there, which gives a token a new secret and ends the URLs made with the old one
 *
 * One URL takes as many files as it was made for (`filesLeft`), and everything
 * that counts against it holds its `AgentTransfer` row FOR UPDATE to the
 * commit. Exhaustive over two slices:
 * 1. `publish`: two publications, a file that is starting, the sweep and the
 *    credential's end or new secret meet on that row, while a call that signed
 *    in before makes another URL.
 * 2. `start`: files start in parts while others are published, deleted and
 *    given up.
 */

type Slice = 'unset' | 'publish' | 'start'
type Request = 'r1' | 'r2'

// Compact scaled bounds preserving every boundary condition (exhaustive BFS < 5s)
const SPARE = 1 // SPARE_UPLOADS, 20

let slice: Slice = 'unset'

// The URL's `AgentTransfer` row, and whose transaction holds it
let urlExists = true
let made = 1 // up to MAX_UPLOAD_FILES, 10,000
let filesLeft = 1
let rowHeld: Request | 'start' | 'no' = 'no'

export function selectSlice(next: 'publish' | 'start', files: 1 | 2) {
  if (slice !== 'unset') return
  if (next === 'start' && files !== 1) return
  slice = next
  made = files
  filesLeft = files
}

// --- 1. Files published through the URL ---

/** A publishing transaction: past `credentialHolds`, then past `takeUpload`. */
type Publication = { step: 'none' | 'allowed' | 'counted'; keyed: boolean }
const NO_PUBLICATION: Publication = { step: 'none', keyed: false }

let publication1: Publication = { ...NO_PUBLICATION }
let publication2: Publication = { ...NO_PUBLICATION }
let published = 0
/** The file behind the key both requests may send. Its `AgentUpload` row keeps the ID of one that was deleted. */
let keyFile: 'none' | 'stored' | 'deleted' = 'none'
/** The row of the connection or named token the URL was made for. A `replaced` token is live, with another secret. */
let credential: 'live' | 'ending' | 'ended' | 'replacing' | 'replaced' = 'live'
/** Another call of the same agent, signed in while the credential was `live`: it makes a URL as well. */
let call: 'none' | 'signed in' | 'checked' = 'none'
let otherUrl = false
let keyStoredTwice = false
let storedKeyRefused = false
let publishedAfterEnd = false

function publicationOf(r: Request): Publication {
  return r === 'r1' ? publication1 : publication2
}

function setPublication(r: Request, next: Publication) {
  if (r === 'r1') publication1 = next
  else publication2 = next
}

/**
 * The bytes are in, and `authorize` asks `credentialHolds`: it holds the
 * credential's row FOR SHARE to the commit, waits for an end that is under way
 * and refuses after one. Every publication holds its account's row by then as
 * well; that is left out here, so the count has to stand on its own.
 */
export function authorizePublication(r: Request, keyed: boolean) {
  if (slice !== 'publish' || publicationOf(r).step !== 'none') return
  // Symmetry breaking: r1 is whichever of the two comes first.
  if (r === 'r2' && publication1.step === 'none') return
  if (credential !== 'live' && credential !== 'replaced') return
  setPublication(r, { step: 'allowed', keyed })
}

/** `takeUpload`: the URL's row is read FOR UPDATE and held to the commit. */
export function takeUpload(r: Request) {
  const { step, keyed } = publicationOf(r)
  if (step !== 'allowed' || rowHeld !== 'no') return
  setPublication(r, { ...NO_PUBLICATION })
  // Gone with its connection: 403.
  if (!urlExists) return
  // Sent before: answered with that file.
  if (keyed && keyFile === 'stored') return
  // Used up: 409.
  if (filesLeft < 1) {
    if (keyed && keyFile === 'stored') storedKeyRefused = true
    return
  }
  rowHeld = r
  setPublication(r, { step: 'counted', keyed })
}

/** The file's row, `recordUpload` and the count commit together. */
export function commitPublication(r: Request) {
  const { step, keyed } = publicationOf(r)
  if (step !== 'counted') return
  if (keyed && keyFile === 'stored') keyStoredTwice = true
  if (credential !== 'live') publishedAfterEnd = true
  published += 1
  filesLeft -= 1
  if (keyed) keyFile = 'stored'
  rowHeld = 'no'
  setPublication(r, { ...NO_PUBLICATION })
}

/** The quota is full, storage stops answering, or the commit itself fails. */
export function rollBackPublication(r: Request) {
  const { step } = publicationOf(r)
  if (step === 'none') return
  if (step === 'counted') rowHeld = 'no'
  setPublication(r, { ...NO_PUBLICATION })
}

export function deleteKeyFile() {
  if (keyFile === 'stored') keyFile = 'deleted'
}

/** `startUpload` for another file: it holds the URL's row while storage opens the upload, and asks nothing of the credential. */
export function startInParts() {
  if (slice !== 'publish' || !urlExists || rowHeld !== 'no') return
  rowHeld = 'start'
}

export function endStart() {
  if (rowHeld === 'start') rowHeld = 'no'
}

/** `deleteExpiredTransfers` takes an expired URL only if nobody holds it (SKIP LOCKED). */
export function sweepExpired() {
  if (slice !== 'publish' || !urlExists || rowHeld !== 'no') return
  urlExists = false
}

export function signIn() {
  if (slice !== 'publish' || credential !== 'live') return
  if (call === 'none' && !otherUrl) call = 'signed in'
}

/**
 * `createTransfer` asks `stillSignedIn`: it holds the credential's row to the
 * commit, waits for whoever is changing it, and refuses a call whose
 * credential has ended or has another secret by then.
 */
export function checkCall() {
  if (call !== 'signed in') return
  if (credential === 'ending' || credential === 'replacing') return
  call = credential === 'live' ? 'checked' : 'none'
}

export function commitOtherUrl() {
  if (call !== 'checked') return
  call = 'none'
  otherUrl = true
}

/** Whether somebody holds the credential's row FOR SHARE. */
function credentialHeld(): boolean {
  if (publication1.step !== 'none' || publication2.step !== 'none') return true
  return call === 'checked'
}

/** Disconnecting, or deleting a token, takes the credential's row first, and so waits for each publication that holds it. */
export function beginCredentialEnd() {
  if (slice !== 'publish' || credential !== 'live' || credentialHeld()) return
  credential = 'ending'
}

/** Its URLs go in that transaction, but for one a start holds (SKIP LOCKED): that one stays until it expires. */
export function commitCredentialEnd() {
  if (credential !== 'ending') return
  credential = 'ended'
  otherUrl = false
  if (rowHeld === 'no') urlExists = false
}

/** `rotateToken` takes the token's row as a deletion does. */
export function beginNewSecret() {
  if (slice !== 'publish' || credential !== 'live' || credentialHeld()) return
  credential = 'replacing'
}

/** The token lives on and would let a URL that was passed over publish, so this waits for the one a start holds. */
export function commitNewSecret() {
  if (credential !== 'replacing' || rowHeld !== 'no') return
  credential = 'replaced'
  urlExists = false
  otherUrl = false
}

// --- 2. Files that start in parts ---

type Key = 'a' | 'b' | 'c'
/** What an `AgentUpload` row says of its key, whether its session is `over` with no file, and whether its file is still there. */
type KeyRow = 'none' | 'arriving' | 'over' | 'stored' | 'deleted'
/** `frees`: it found the places used up, and drops the rows whose sessions are over. */
type Start = { step: 'none' | 'looked' | 'counted'; key: Key; frees: boolean }
const NO_START: Start = { step: 'none', key: 'a', frees: false }

let start1: Start = { ...NO_START }
let start2: Start = { ...NO_START }
let keys: { a: KeyRow; b: KeyRow; c: KeyRow } = {
  a: 'none',
  b: 'none',
  c: 'none',
}
let storedKeyLost = false
let refusedForNothing = false

function startOf(r: Request): Start {
  return r === 'r1' ? start1 : start2
}

function setStart(r: Request, next: Start) {
  if (r === 'r1') start1 = next
  else start2 = next
}

/** Nobody has named this key yet. */
function unnamed(key: Key): boolean {
  if (start1.step !== 'none' && start1.key === key) return false
  if (start2.step !== 'none' && start2.key === key) return false
  return keys[key] === 'none'
}

/** Symmetry breaking: the keys are alike, so they are first named in order. */
function outOfOrder(key: Key): boolean {
  return (key === 'b' && unnamed('a')) || (key === 'c' && unnamed('b'))
}

/** The uploads the URL has unfinished, but for one key. */
function arriving(except: Key | 'none'): number {
  let count = 0
  for (const key of ['a', 'b', 'c'] as const)
    if (key !== except && keys[key] === 'arriving') count += 1
  return count
}

/** The rows that name no file, which is what `startUpload` counts first. */
function unfinished(except: Key | 'none'): number {
  let count = arriving(except)
  for (const key of ['a', 'b', 'c'] as const)
    if (key !== except && keys[key] === 'over') count += 1
  return count
}

/** `continueParts` finds no stored file under the key, no session, and a URL that still takes a file. */
export function lookForStart(r: Request, key: Key) {
  if (slice !== 'start' || startOf(r).step !== 'none') return
  if (r === 'r2' && start1.step === 'none') return
  if (keys[key] === 'stored' || keys[key] === 'arriving') return
  if (filesLeft < 1 || outOfOrder(key)) return
  setStart(r, { step: 'looked', key, frees: false })
}

/**
 * `startUpload`, with the URL's row held to the commit: what was stored since
 * is answered, and one more than the URL may leave unfinished is refused. Only
 * with the places used up does it ask which of them are over (`ended`).
 */
export function countStart(r: Request) {
  const { step, key } = startOf(r)
  if (step !== 'looked' || rowHeld !== 'no') return
  const places = filesLeft + SPARE
  const frees = unfinished(key) >= places
  if (keys[key] === 'stored' || (frees && arriving(key) >= places)) {
    if (keys[key] !== 'stored' && arriving(key) < places)
      refusedForNothing = true
    setStart(r, { ...NO_START })
    return
  }
  rowHeld = r
  setStart(r, { step: 'counted', key, frees })
}

/** A row whose session is over goes with the start that needed its place. */
function freed(row: KeyRow): KeyRow {
  return row === 'over' ? 'none' : row
}

/** The session is open and the key's row says a file is arriving, also where it named one that was deleted. */
export function commitStart(r: Request) {
  const { step, key, frees } = startOf(r)
  if (step !== 'counted') return
  if (keys[key] === 'stored') storedKeyLost = true
  if (frees) keys = { a: freed(keys.a), b: freed(keys.b), c: freed(keys.c) }
  keys = { ...keys, [key]: 'arriving' }
  rowHeld = 'no'
  setStart(r, { ...NO_START })
}

/** Storage does not open the upload: nothing is noted. */
export function rollBackStart(r: Request) {
  if (startOf(r).step !== 'counted') return
  rowHeld = 'no'
  setStart(r, { ...NO_START })
}

/** Another request publishes through the URL, in parts or whole, with a key or without one. */
export function publishMeanwhile(key: Key | 'no key') {
  if (slice !== 'start' || rowHeld !== 'no' || filesLeft < 1) return
  if (key !== 'no key') {
    if (keys[key] === 'stored' || outOfOrder(key)) return
    keys = { ...keys, [key]: 'stored' }
  }
  filesLeft -= 1
}

export function deleteMeanwhile(key: Key) {
  if (keys[key] === 'stored') keys = { ...keys, [key]: 'deleted' }
}

/** The file is refused at last, or its sender never comes back: its session goes, and its row stays. */
export function giveUp(key: Key) {
  if (keys[key] === 'arriving') keys = { ...keys, [key]: 'over' }
}

// --- Invariants ---

/** An upload URL never publishes more files than it was made for. */
export function publishesAtMostWhatItWasMadeFor(): boolean {
  return published <= made
}

/** The count follows the files: a publication that rolls back takes nothing. */
export function countFollowsPublications(): boolean {
  return slice !== 'publish' || filesLeft === made - published
}

/** A key is stored once; only a file that was deleted since is taken again. */
export function keyPublishesOnce(): boolean {
  return !keyStoredTwice
}

/** Sending a stored file again is answered with it, also when the URL is used up. */
export function storedKeyIsAnswered(): boolean {
  return !storedKeyRefused
}

/** No file is published once the end of the URL's credential, or its new secret, has committed, not even through a URL that end passed over. */
export function noPublishAfterRevocation(): boolean {
  return !publishedAfterEnd
}

/** A token's new secret leaves no URL that was made with the old one, nor one made by a call that had signed in with it. */
export function noUrlOutlivesItsSecret(): boolean {
  return credential !== 'replaced' || (!urlExists && !otherUrl)
}

/** Files started at once cannot leave more unfinished than the URL was made for and the spare ones. */
export function unfinishedUploadsBounded(): boolean {
  return unfinished('none') <= made + SPARE
}

/** An upload that was refused or given up takes no other's place. */
export function givenUpUploadsLeaveTheirPlace(): boolean {
  return !refusedForNothing
}

/** A key that was stored never goes back to arriving while its file is there. */
export function storedKeyNeverStartsOver(): boolean {
  return !storedKeyLost
}
