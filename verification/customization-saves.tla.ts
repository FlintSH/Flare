/**
 * Formal TLA-ts model of who saves the instance's look, and what a favicon
 * leaves behind:
 * - `lib/customization/store.ts` (`saveAppearance`)
 * - `lib/customization/favicon/server.ts` (`saveFavicon`, `removeFavicon`, `replaceSavedFavicon`)
 * - `lib/mcp/tools/own-image.ts` (`ownImage`, `stillShareable`)
 * - `lib/mcp/publish-check.ts` (`stillAllowed`)
 *
 * An agent's image is read, and a favicon stored, before the settings lock is
 * taken. In that time its connection can end, the owner can hide the file it
 * came from, and somebody else can save. So the save asks again under the lock
 * and holds the answer to its commit.
 *
 * Exhaustive over an agent and an administrator who save one favicon or one
 * appearance each. What each command does to the drafts is in
 * `client-library-customization.tla.ts`.
 */

type Saver = 'agent' | 'screen'
type Step =
  | 'idle'
  | 'read' // has the image, and the revision it changes
  | 'stored' // its favicon is an object in storage, linked by nothing
  | 'locked' // holds the settings lock, checked
  | 'refused'
  | 'done'

let what: 'unset' | 'favicon' | 'appearance' = 'unset'
let steps: { agent: Step; screen: Step } = { agent: 'idle', screen: 'idle' }

let connected = true
let fileShared = true

/** Whose upload the settings name, and each upload's object. */
let favicon: 'none' | Saver = 'none'
let objects: {
  agent: 'none' | 'stored' | 'gone'
  screen: 'none' | 'stored' | 'gone'
} = { agent: 'none', screen: 'none' }
/** How often each object's deletion was queued. */
let queued: { agent: number; screen: number } = { agent: 0, screen: 0 }
/** What `readConfig(tx)` found under the lock. */
let previous: { agent: 'none' | Saver; screen: 'none' | Saver } = {
  agent: 'none',
  screen: 'none',
}

/** The studio's revision counts its saves. `changes` is how many of them its document still holds. */
let revision = 0
let changes = 0
let seen: { agent: number; screen: number } = { agent: 0, screen: 0 }

let savedWhileDisconnected = false
let showedHiddenImage = false

export function chooseSave(next: 'favicon' | 'appearance') {
  if (what === 'unset') what = next
}

function moveTo(by: Saver, step: Step) {
  steps = { ...steps, [by]: step }
}

/** `lockSettings`, one at a time to the commit. */
function settingsHeld(): boolean {
  return steps.agent === 'locked' || steps.screen === 'locked'
}

/** `stillShareable` and `stillAllowed` take their rows `FOR SHARE`. */
function rowsHeld(): boolean {
  return steps.agent === 'locked'
}

/** `ownImage` refuses a file that is not shared. The appearance is changed as it is at this revision. */
export function read(by: Saver) {
  if (what === 'unset' || steps[by] !== 'idle') return
  if (by === 'agent' && (!connected || !fileShared)) return
  seen = { ...seen, [by]: revision }
  moveTo(by, 'read')
}

/** `saveFavicon` gives every upload an object of its own. */
export function storeFavicon(by: Saver) {
  if (what !== 'favicon' || steps[by] !== 'read') return
  objects = { ...objects, [by]: 'stored' }
  moveTo(by, 'stored')
}

/** `lockSettings`, the agent's checks, and the settings as they are now. */
export function lockAndCheck(by: Saver) {
  const ready = what === 'favicon' ? 'stored' : 'read'
  if (steps[by] !== ready || settingsHeld()) return
  if (by === 'agent' && !fileShared) return moveTo(by, 'refused')
  if (by === 'agent' && !connected) return moveTo(by, 'refused')
  previous = { ...previous, [by]: favicon }
  moveTo(by, 'locked')
}

/** `replaceSavedFavicon`: the new address, and the replaced object's deletion, in one commit. */
export function commitFavicon(by: Saver) {
  if (what !== 'favicon' || steps[by] !== 'locked') return
  noteAccess(by)
  const replaced = previous[by]
  if (replaced !== 'none')
    queued = { ...queued, [replaced]: queued[replaced] + 1 }
  favicon = by
  moveTo(by, 'done')
}

/** `saveAppearance`: `transitionAppearance` answers 409 when the revision has moved on. */
export function commitAppearance(by: Saver) {
  if (what !== 'appearance' || steps[by] !== 'locked') return
  if (seen[by] !== revision) return moveTo(by, 'done')
  noteAccess(by)
  revision += 1
  changes = seen[by] + 1
  moveTo(by, 'done')
}

function noteAccess(by: Saver) {
  if (by !== 'agent') return
  if (!connected) savedWhileDisconnected = true
  if (!fileShared) showedHiddenImage = true
}

/** `saveFavicon` deletes the object it stored when its save is refused. */
export function dropUnsaved(by: Saver) {
  if (steps[by] !== 'refused') return
  if (objects[by] === 'stored') objects = { ...objects, [by]: 'gone' }
  moveTo(by, 'done')
}

/** `removeFavicon`, in one step because nothing is stored before its lock. */
export function removeFavicon() {
  if (favicon === 'none' || settingsHeld()) return
  queued = { ...queued, [favicon]: queued[favicon] + 1 }
  favicon = 'none'
}

/** The storage deletion worker. */
export function deleteQueued(object: Saver) {
  if (queued[object] === 0 || objects[object] !== 'stored') return
  objects = { ...objects, [object]: 'gone' }
}

/** The owner makes the image's file private, or gives it a password. */
export function hideFile() {
  if (fileShared && !rowsHeld()) fileShared = false
}

export function endConnection() {
  if (connected && !rowsHeld()) connected = false
}

// --- Invariants ---

/** Pages never link a favicon whose image is gone. */
export function savedFaviconIsThere(): boolean {
  return favicon === 'none' || objects[favicon] === 'stored'
}

/** Every favicon that is not the saved one is deleted, once. None is left in storage for good. */
export function replacedFaviconsAreDeletedOnce(): boolean {
  for (const by of ['agent', 'screen'] as const) {
    if (queued[by] > 1) return false
    if (steps[by] !== 'done' || objects[by] !== 'stored') continue
    if (favicon !== by && queued[by] === 0) return false
  }
  return true
}

/** An image its owner has hidden is not made one that anyone can see, by a connection that may not change sharing. */
export function hiddenImageIsNeverShown(): boolean {
  return !showedHiddenImage
}

/** An agent whose connection has ended saves nothing. */
export function savesOnlyWhileConnected(): boolean {
  return !savedWhileDisconnected
}

/** A save never undoes one it has not seen. */
export function noSaveUndoesAnother(): boolean {
  return changes === revision
}
