/**
 * Formal TLA-ts model of a file sent in parts through an MCP upload URL:
 * - `lib/mcp/upload-url.ts` (`continueParts`/`nextStep`, `receivePart`)
 * - `lib/uploads/chunks.ts` (`requireUploadMetadata`, `recordUploadedPart`, `assembleChunkUpload`/`joinParts`, `forgetChunkUpload`, `withUploadLock`)
 * - `lib/uploads/part-size.ts` (`partSizeFor`)
 *
 * A URL opens the same session ID for the same file every time, so a sender
 * that was cut off carries on where it stopped. The ID therefore outlives the
 * session: a file can be stored, deleted and sent again, and a publication can
 * fail after storage joined the parts. Each opening keeps its parts under a
 * storage key of its own, which is what tells one from the next.
 *
 * Exhaustive over two senders of one file, a part whose record comes late, the
 * owner deleting the file, refused and lost commits, a lock that ends before
 * storage has put the file together, and a server that stops. The two reach
 * different servers: on one, the second waits for what the first is putting
 * together (`joining`). What the account's own clients do with a session is in
 * `uploads-chunks.tla.ts`, and what the URL counts in `mcp-upload-urls.tla.ts`.
 */
import {
  MAX_UPLOAD_PARTS,
  MIN_PART_BYTES,
  PROXY_MAX_PART_BYTES,
  partSizeFor,
} from '../lib/uploads/part-size'

const MiB = 1024 * 1024

/** Every part is one the proxies pass and S3 takes, there are at most as many as S3 allows, and together they are the file. */
function cutsWell(size: number, partBytes: number | null): boolean {
  if (partBytes === null) return size > MAX_UPLOAD_PARTS * PROXY_MAX_PART_BYTES
  if (partBytes < MIN_PART_BYTES || partBytes > PROXY_MAX_PART_BYTES)
    return false
  const count = Math.ceil(size / partBytes)
  const last = size - (count - 1) * partBytes
  return count <= MAX_UPLOAD_PARTS && last > 0 && last <= partBytes
}

/** Sizes on and around every step of `partSizeFor`, up to a file no upload URL takes. */
const _PARTS_CUT_WELL = [
  1,
  5 * MiB,
  100 * MiB,
  1024 * MiB,
  10 * 1024 * MiB,
  100 * 1024 * MiB,
  600 * 1024 * MiB,
  MAX_UPLOAD_PARTS * PROXY_MAX_PART_BYTES,
].every((size) =>
  [size, size + 1, Math.max(1, size - 1)].every((bytes) =>
    cutsWell(bytes, partSizeFor(bytes))
  )
)

type Sender = 's1' | 's2'

// Compact scaled bounds preserving every boundary condition (exhaustive BFS < 10s)
const MAX_OPENINGS = 2

/** The session file under the one ID, from which opening it is, and what it has on record. One part stands for all of them. */
type Session = {
  opening: number // 0 = no session
  part: 'none' | 'short' | 'full'
  partOf: number // the opening whose storage key the recorded part is under
}
const NO_SESSION: Session = { opening: 0, part: 'none', partOf: 0 }
let session: Session = { ...NO_SESSION }

/** The last opening whose parts storage joined. They are gone from there on. */
let joined = 0
/** Whether the object it joined them into is there. */
let object = false
/** The opening the stored file came from; 0 while there is none. */
let file = 0

type Step =
  | 'idle'
  | 'opening' // found no session, has everything to open one
  | 'sending' // found a session
  | 'complete' // read that every part is in
  | 'joining' // took the upload's lock, and storage is putting the parts together
  | 'publishing' // storage has
  | 'lost' // it failed with the parts gone, and the lock went with its transaction
  | 'failed' // storage failed, and still has the parts
  | 'published' // committed, the session is still there
type SenderState = { step: Step; opening: number }
const IDLE: SenderState = { step: 'idle', opening: 0 }
let sender1: SenderState = { ...IDLE }
let sender2: SenderState = { ...IDLE }
/** Whose publication holds the upload's lock (`withUploadLock`). */
let lock: Sender | 'no' = 'no'

/** A part stored for one opening whose record is still to come: `recordUploadedPart` before and after it read the session under the lock. */
let late: { step: 'none' | 'stored' | 'read'; opening: number } = {
  step: 'none',
  opening: 0,
}

let assembledShort = false
let stuck = false
let droppedUnfinished = false
let storedTwice = false
let refusedWhileStored = false
let publishedElsewhere = false

function senderOf(s: Sender): SenderState {
  return s === 's1' ? sender1 : sender2
}

function setSender(s: Sender, step: Step, opening: number) {
  if (s === 's1') sender1 = { step, opening }
  else sender2 = { step, opening }
}

/** `withUploadLock(id)`, held through a publication and while a part is recorded. */
function lockHeld(): boolean {
  return lock !== 'no' || late.step === 'read'
}

/** Its transaction is over, and so is the lock. */
function endPublication(s: Sender, step: Step, opening: number) {
  if (lock === s) lock = 'no'
  setSender(s, step, opening)
}

/** `storedUpload`: the key names a file that is still there. */
function stored(): boolean {
  return file !== 0
}

/** `forgetChunkUpload(id, metadata)`: only the session of that opening, not one opened since. */
function forget(opening: number) {
  if (session.opening !== opening) return
  if (session.opening > joined) droppedUnfinished = true
  session = { ...NO_SESSION }
}

/** The session is gone. `continueParts` looks for the file once more before it says so. */
function answerGone(s: Sender) {
  setSender(s, 'idle', 0)
  if (stored()) return
  if (file !== 0) refusedWhileStored = true
}

/** `continueParts`: a stored file is the answer, otherwise it looks for the session. */
export function ask(s: Sender) {
  if (senderOf(s).step !== 'idle' || stored()) return
  // Symmetry breaking: s1 is whichever of the two comes first.
  if (s === 's2' && sender1.step === 'idle') return
  setSender(s, session.opening === 0 ? 'opening' : 'sending', 0)
}

/** Under the lock: joins a session opened since, is answered with a file stored since (`startUpload`), or opens one. */
export function openSession(s: Sender) {
  if (senderOf(s).step !== 'opening' || lockHeld()) return
  if (session.opening !== 0) return setSender(s, 'sending', 0)
  if (stored()) return setSender(s, 'idle', 0)
  if (joined >= MAX_OPENINGS) return
  session = { opening: joined + 1, part: 'none', partOf: 0 }
  setSender(s, 'sending', 0)
}

/** A part counts once it is on record with the size it should have. */
function arrived(part: Session['part']): boolean {
  return part === 'full'
}

/** `requireUploadMetadata`, and then which parts have arrived: the sender is asked for the others. */
export function readParts(s: Sender) {
  if (senderOf(s).step !== 'sending') return
  if (session.opening === 0) return answerGone(s)
  if (!arrived(session.part)) return setSender(s, 'idle', 0)
  if (session.part !== 'full') assembledShort = true
  setSender(s, 'complete', session.opening)
}

/** `joinParts` under the lock: a file published before is the answer, otherwise storage puts the parts together. */
export function startJoin(s: Sender) {
  const { step, opening } = senderOf(s)
  if (step !== 'complete' || lockHeld()) return
  if (session.opening === 0) return answerGone(s)
  if (file === opening) return setSender(s, 'published', opening)
  // `partsAreGone`: storage has nothing to join, and never will.
  if (joined >= opening) return setSender(s, 'lost', opening)
  lock = s
  setSender(s, 'joining', opening)
}

/** The transaction runs out of time while its publication goes on, and the lock is free for another. */
export function endLock(s: Sender) {
  if (lock === s) lock = 'no'
}

/** Storage has the object. Whoever was joining the same parts finds them gone, or had them all open. */
export function finishJoin(s: Sender, open: boolean) {
  const { step, opening } = senderOf(s)
  if (step !== 'joining') return
  if (joined >= opening && !open) return endPublication(s, 'lost', opening)
  if (joined <= opening) {
    joined = opening
    object = true
  }
  setSender(s, 'publishing', opening)
}

/** Storage does not answer, or its disk is full: it keeps the parts. */
export function failJoin(s: Sender) {
  const { step, opening } = senderOf(s)
  if (step === 'joining') endPublication(s, 'failed', opening)
}

/** `finalizeUpload` commits the file in the transaction that holds the lock. What `takeUpload` asks once more there is left out. */
export function commitFile(s: Sender) {
  const { step, opening } = senderOf(s)
  if (step !== 'publishing') return
  if (lock !== s) return endPublication(s, 'lost', opening)
  if (file !== 0) storedTwice = true
  file = opening
  endPublication(s, 'published', opening)
}

/** `finalizeUpload` refuses, as when the quota is full or the role has changed, or the commit itself fails. */
export function refuseFile(s: Sender) {
  const { step, opening } = senderOf(s)
  if (step === 'publishing') endPublication(s, 'lost', opening)
}

/**
 * It takes the lock again. A file that was published meanwhile is the answer.
 * Otherwise none was and none is about to be: the object goes, and with the
 * parts gone so does the session.
 */
export function cleanUp(s: Sender) {
  const { step, opening } = senderOf(s)
  if ((step !== 'lost' && step !== 'failed') || lockHeld()) return
  if (file === opening) return setSender(s, 'published', opening)
  if (joined === opening) object = false
  if (step === 'lost') {
    forget(opening)
    if (session.opening === opening) stuck = true
  }
  setSender(s, 'idle', 0)
}

/** A server stops anywhere between taking the lock and cleaning up: nobody does. */
export function stopServer(s: Sender) {
  const { step } = senderOf(s)
  if (step === 'joining' || step === 'publishing')
    return endPublication(s, 'idle', 0)
  if (step === 'lost' || step === 'failed') setSender(s, 'idle', 0)
}

/** The answer is the file, and its session is dropped, without the lock. */
export function forgetPublished(s: Sender) {
  const { step, opening } = senderOf(s)
  if (step !== 'published') return
  forget(opening)
  setSender(s, 'idle', 0)
}

/** `receivePart`: a part is stored and recorded with its size. One cut short does not count, and is asked for again. */
export function sendPart(size: 'short' | 'full') {
  if (session.opening === 0 || lockHeld() || file === session.opening) return
  session = { ...session, part: size, partOf: session.opening }
}

/** A part is stored, and its request goes slowly from there. */
export function storeLatePart() {
  if (late.step !== 'none' || session.opening === 0) return
  if (joined >= session.opening) return
  late = { step: 'stored', opening: session.opening }
}

/** `recordUploadedPart` reads the session under the lock: one of another opening, or of a published file, takes no more parts. */
export function readForLatePart() {
  if (late.step !== 'stored' || lockHeld()) return
  const { opening } = late
  if (session.opening !== opening || file === opening)
    late = { step: 'none', opening: 0 }
  else late = { step: 'read', opening }
}

/** It writes the session back with the part, also where it was forgotten meanwhile. */
export function recordLatePart() {
  if (late.step !== 'read') return
  const now = session.opening === 0 ? late.opening : session.opening
  session = { opening: now, part: 'full', partOf: late.opening }
  late = { step: 'none', opening: 0 }
}

/** The owner deletes the file, and its object with it. */
export function deleteFile() {
  if (file === 0) return
  file = 0
  object = false
}

/** `requireUploadMetadata`: a session answers only to the URL that opened it. */
function answersTo(client: 'url' | 'account'): boolean {
  return client === 'url'
}

/** The web app or an API client completes it by its ID, past the URL's count and the agent's last check. */
export function completeElsewhere() {
  if (session.opening === 0 || !answersTo('account')) return
  publishedElsewhere = true
}

// --- Invariants ---

export function partsCutWell(): boolean {
  return _PARTS_CUT_WELL
}

/** The same file sent twice at once, or again, is stored once. */
export function fileStoredOnce(): boolean {
  return !storedTwice
}

/** A stored file keeps its contents, however late another request for it gives up. */
export function storedFileKeepsItsObject(): boolean {
  return file === 0 || (file === joined && object)
}

/** A part counts for the opening it was stored for, and no other. */
export function recordedPartsAreInTheirStorage(): boolean {
  return session.part === 'none' || session.partOf === session.opening
}

/** Parts are put together only once every one is whole. */
export function assemblesOnlyWholeParts(): boolean {
  return !assembledShort
}

/**
 * However a publication ended, the next try starts from nothing: one that
 * finds its parts gone leaves no session behind to fail the same way again.
 */
export function uploadIsNeverStuck(): boolean {
  return !stuck
}

/** A late clean-up never drops a session that was opened since, with what has arrived for it. */
export function unfinishedSessionStays(): boolean {
  return !droppedUnfinished
}

/** A sender is never told its upload is gone while its file is stored. */
export function storedFileIsTheAnswer(): boolean {
  return !refusedWhileStored
}

/** Only the URL that opened a session publishes it. */
export function onlyItsUrlPublishesIt(): boolean {
  return !publishedElsewhere
}
