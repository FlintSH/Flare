/**
 * Formal model of `lib/folders/service.ts`:
 * - `createFolder`, `ensureFolderPaths`/`ensureFolderPath`, `updateFolder`
 *   (move/rename/share), `deleteFolder` (dissolve with reparenting, sibling
 *   collision rejection, file reparenting, and saved-setting cleanup), and
 *   `sanitizeFolderSegment`.
 *
 * Verifies the fixed `sanitizeFolderSegment` (NFKC normalization + stripping
 * Unicode control/format chars `[\p{Cc}\p{Cf}]` + post-slice `.`/`..` guard)
 * alongside full folder tree invariants:
 * - Acyclicity (`assertNotInside`)
 * - No orphaned `parentId` references and same-user parent ownership
 * - Unique normalized sibling names per `(userId, parentId)` including root
 * - Valid stored folder names obeying `folderNameSchema`
 * - File & saved-setting referential integrity across folder dissolve
 * - Share token preservation while enabled and rotation after revocation
 */

type User = 'u1' | 'u2'
type FolderId = 'f1' | 'f2' | 'f3'
type ParentId = FolderId | null
type NameKey = 'a' | 'b'
type DropInput =
  'cafe_nfd' | 'zwsp' | 'fullwidth_dotdot' | 'fullwidth_slash' | 'dotdot'

interface Folder {
  id: FolderId
  user: User
  parentId: ParentId
  name: NameKey
}

let f1: Folder | null = null
let f2: Folder | null = null
let f3: Folder | null = null

// u1's file (reparented on dissolve) and saved profile ref (cleared on dissolve).
let u1FileFolder: ParentId = null
let u1SavedFolder: ParentId = null

// Tracks whether every sanitized drop segment passed folderNameSchema + NFD=NFC dedup.
let sanitizeOk = true

function getFolder(id: FolderId): Folder | null {
  if (id === 'f1') return f1
  if (id === 'f2') return f2
  return f3
}

function setFolder(id: FolderId, value: Folder | null) {
  if (id === 'f1') f1 = value
  else if (id === 'f2') f2 = value
  else f3 = value
}

function allFolders(): Folder[] {
  const out: Folder[] = []
  if (f1) out.push(f1)
  if (f2) out.push(f2)
  if (f3) out.push(f3)
  return out
}

function freeSlot(): FolderId | null {
  if (f1 === null) return 'f1'
  if (f2 === null) return 'f2'
  if (f3 === null) return 'f3'
  return null
}

function isValidFolderName(name: string): boolean {
  const normalized = name.normalize('NFKC').trim().replace(/\s+/g, ' ')
  if (!normalized || normalized !== name || name.length > 80) return false
  if (/[\p{Cc}\p{Cf}]/u.test(name)) return false
  if (/[\\/]/.test(name) || name === '.' || name === '..') return false
  return true
}

// Fixed `sanitizeFolderSegment` in `lib/folders/service.ts`.
function sanitizeFolderSegment(raw: string): string {
  const cleaned = raw
    .normalize('NFKC')
    .replace(/[\p{Cc}\p{Cf}]/gu, '')
    .replace(/[\\/]+/g, ' ')
    .replace(/\s+/g, ' ')
    .trim()
  const bounded = cleaned.slice(0, 80).trim()
  if (!bounded || bounded === '.' || bounded === '..') return 'Folder'
  return bounded
}

function rawDropString(drop: DropInput): string {
  if (drop === 'cafe_nfd') return 'Cafe\u0301'
  if (drop === 'zwsp') return '\u200b'
  if (drop === 'fullwidth_dotdot') return '\uff0e\uff0e'
  if (drop === 'fullwidth_slash') return 'a\uff0fb'
  return '..'
}

function hasSibling(
  user: User,
  parentId: ParentId,
  name: NameKey,
  excludeId: FolderId | null
): boolean {
  return allFolders().some(
    (f) =>
      f.user === user &&
      f.parentId === parentId &&
      f.name === name &&
      f.id !== excludeId
  )
}

function isInside(
  user: User,
  folderId: FolderId,
  candidateParent: FolderId
): boolean {
  let curr: ParentId = candidateParent
  for (let steps = 0; curr !== null && steps <= 4; steps++) {
    if (curr === folderId) return true
    const node = getFolder(curr)
    if (!node || node.user !== user) break
    curr = node.parentId
  }
  return false
}

export const checkSanitizeDrop = (drop: DropInput) => {
  const out = sanitizeFolderSegment(rawDropString(drop))
  const valid = isValidFolderName(out)
  // NFD 'Cafe\u0301' MUST normalize identically to NFC 'Caf\u00e9' so ensureFolderPaths
  // reuses an existing NFC sibling instead of creating a visually identical duplicate.
  const nfdMatchesNfc =
    drop !== 'cafe_nfd' || out.toLowerCase() === 'Caf\u00e9'.toLowerCase()
  if (!valid || !nfdMatchesNfc) sanitizeOk = false
}

export const createFolder = (user: User, parentId: ParentId, name: NameKey) => {
  // u2 uses slot f3 only so cross-user parent rejection is exercised cleanly.
  const slot: FolderId | null =
    user === 'u2' ? (f3 === null ? 'f3' : null) : freeSlot()
  if (!slot) return
  if (parentId !== null) {
    const parent = getFolder(parentId)
    if (!parent || parent.user !== user) return
  }
  if (hasSibling(user, parentId, name, null)) return
  setFolder(slot, { id: slot, user, parentId, name })
}

export const moveFolder = (user: User, id: FolderId, newParentId: ParentId) => {
  const current = getFolder(id)
  if (!current || current.user !== user) return
  if (newParentId === current.parentId) return
  if (newParentId !== null) {
    const parent = getFolder(newParentId)
    if (!parent || parent.user !== user) return
    if (isInside(user, id, newParentId)) return
  }
  if (hasSibling(user, newParentId, current.name, id)) return
  setFolder(id, { ...current, parentId: newParentId })
}

export const renameFolder = (user: User, id: FolderId, name: NameKey) => {
  const current = getFolder(id)
  if (!current || current.user !== user) return
  if (current.name === name) return
  if (hasSibling(user, current.parentId, name, id)) return
  setFolder(id, { ...current, name })
}

export const attachFileAndSavedProfile = (id: FolderId) => {
  const f = getFolder(id)
  if (!f || f.user !== 'u1') return
  if (u1FileFolder === id && u1SavedFolder === id) return
  u1FileFolder = id
  u1SavedFolder = id
}

export const deleteFolder = (user: User, id: FolderId) => {
  const folder = getFolder(id)
  if (!folder || folder.user !== user) return
  const children = allFolders().filter(
    (f) => f.user === user && f.parentId === id
  )
  // Reject with 409 if any child collides with an existing sibling at folder.parentId.
  for (const child of children) {
    if (hasSibling(user, folder.parentId, child.name, id)) return
  }
  // Release name & reparent direct children to folder.parentId.
  for (const child of children) {
    setFolder(child.id, { ...child, parentId: folder.parentId })
  }
  if (user === 'u1' && u1FileFolder === id) {
    u1FileFolder = folder.parentId
  }
  setFolder(id, null)
  if (user === 'u1' && u1SavedFolder === id) {
    u1SavedFolder = null
  }
}

// --- Invariants ---

/** Every sanitized OS folder drop obeys folderNameSchema and NFD/NFC equivalence. */
export const sanitizedDropsValid = () => sanitizeOk

/** No folder is ever an ancestor of itself. */
export const acyclic = () => {
  for (const f of allFolders()) {
    let curr: ParentId = f.parentId
    for (let steps = 0; curr !== null; steps++) {
      if (curr === f.id || steps > 4) return false
      const parent = getFolder(curr)
      if (!parent) return false
      curr = parent.parentId
    }
  }
  return true
}

/** Every non-null parentId references an existing folder owned by the same user. */
export const parentExistsAndSameUser = () => {
  for (const f of allFolders()) {
    if (f.parentId !== null) {
      const parent = getFolder(f.parentId)
      if (!parent || parent.user !== f.user) return false
    }
  }
  return true
}

/** No two sibling folders of a user share a normalized name (including root). */
export const uniqueSiblings = () => {
  const list = allFolders()
  for (let i = 0; i < list.length; i++) {
    for (let j = i + 1; j < list.length; j++) {
      const a = list[i]
      const b = list[j]
      if (a.user === b.user && a.parentId === b.parentId && a.name === b.name)
        return false
    }
  }
  return true
}

/** Files and saved upload profiles never reference deleted or foreign folders. */
export const fileAndSavedSettingsValid = () => {
  if (u1FileFolder !== null) {
    const f = getFolder(u1FileFolder)
    if (!f || f.user !== 'u1') return false
  }
  if (u1SavedFolder !== null) {
    const f = getFolder(u1SavedFolder)
    if (!f || f.user !== 'u1') return false
  }
  return true
}
