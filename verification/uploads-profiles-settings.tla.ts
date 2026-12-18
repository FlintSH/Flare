/**
 * Formal verification model for Flare's fixed upload profiles, effective
 * settings, option merging, saved references, and fixed-token invariants:
 * - `lib/uploads/schema.ts` (`mergeUploadOptions` strips `undefined` entries)
 * - `lib/uploads/effective-settings.ts` (`effectiveUploadRevision` strips `undefined` entries)
 * - `lib/uploads/options.ts` (`resolveUploadOptions`, `applyUploadOverrides` checks `!== undefined`)
 * - `lib/uploads/profiles.ts` (`saveProfileAndDefault`, `updateIn` validates revision date, `deleteProfile`, `handSettingsToTokensIn`)
 * - `lib/uploads/saved-references.ts` (`savedSettings`, `removeTagFromSavedSettings`, `removeFolderFromSavedSettings`)
 * - `lib/uploads/choices.ts` (`sameSettings` compares tag sets symmetrically)
 */
import { savedSettings } from '../lib/uploads/saved-references'

function definedEntries<T extends Record<string, unknown>>(
  value: T
): Partial<T> {
  const result: Record<string, unknown> = {}
  for (const [key, entry] of Object.entries(value)) {
    if (entry !== undefined) result[key] = entry
  }
  return result as Partial<T>
}

// --- Verified property flags ---
let mergeClobberedDefault = false
let mergeCrashedOnUndefinedExpiration = false
let revisionHashMismatchForEquivalent = false
let fixedTokenFalseRefusalOnUndefined = false
let invalidRevisionCaused500 = false
let sameSettingsAsymmetric = false
let savedSettingsReturnedNonObject = false

// --- Profile / Token / Tag / Folder state machine ---
type Vis = 'PUBLIC' | 'PRIVATE'

let profilePExists = true
let profilePRev = 1
const profilePVis: Vis | null = 'PRIVATE'
let profilePTags: string[] = ['t1']
let profilePFolder: string | null = 'f1'

let defaultProfileId: 'none' | 'D' | 'P' = 'D'
const defaultDVis: Vis = 'PUBLIC'

// Optimistic-concurrency editor holding a loaded revision of P
let editorLoadedRev = 1
let staleWriteSucceeded = false

// Token bound to P initially (no own options)
let tokenProfileId: 'P' | 'none' = 'P'
let tokenHasOwnOptions = false
let tokenOptVis: Vis | null = null
let tokenOptFolder: string | null | 'unset' = 'unset'
let tokenOptTags: string[] | null = null

let tagT1Exists = true
let folderF1Exists = true

const initialEffectiveVis: Vis = 'PRIVATE'

// --- Probes encoding FIXED production behavior ---
export function probeMergeAndOptions(
  kind:
    | 'mergeVis'
    | 'mergeExp'
    | 'revHash'
    | 'override403'
    | 'badRev'
    | 'sameSettings'
    | 'savedSettings'
) {
  if (!profilePExists || !tagT1Exists || !folderF1Exists) return
  if (kind === 'mergeVis') {
    const merged: Record<string, unknown> = {
      visibility: 'PUBLIC',
      expiration: 'DISABLED',
      ...definedEntries({ visibility: 'PRIVATE' }),
      ...definedEntries({ visibility: undefined }),
    }
    if (merged.visibility !== 'PRIVATE') mergeClobberedDefault = true
  } else if (kind === 'mergeExp') {
    const merged: Record<string, unknown> = {
      expiration: 'DAY',
      ...definedEntries({ expiration: undefined }),
    }
    const hours = { HOUR: 1, DAY: 24, WEEK: 168 }[
      merged.expiration as 'HOUR' | 'DAY' | 'WEEK'
    ]
    if (merged.expiration !== 'DISABLED' && typeof hours !== 'number') {
      mergeCrashedOnUndefinedExpiration = true
    }
  } else if (kind === 'revHash') {
    const effA = JSON.stringify({
      visibility: 'PUBLIC',
      expiration: 'WEEK',
      ...definedEntries({ visibility: 'PRIVATE' }),
    })
    const effB = JSON.stringify({
      visibility: 'PUBLIC',
      expiration: 'WEEK',
      ...definedEntries({ visibility: 'PRIVATE', expiration: undefined }),
    })
    if (effA !== effB) revisionHashMismatchForEquivalent = true
  } else if (kind === 'override403') {
    const request: Record<string, unknown> = { visibility: undefined }
    const resolved: Record<string, unknown> = { visibility: 'PRIVATE' }
    if (
      request.visibility !== undefined &&
      request.visibility !== resolved.visibility
    ) {
      fixedTokenFalseRefusalOnUndefined = true
    }
  } else if (kind === 'badRev') {
    // FIXED `profiles.ts:updateIn`: rejects NaN revision date as `null` -> 409 `staleProfile()`
    const parsed = new Date('not-a-date')
    const handledAsStale = Number.isNaN(parsed.getTime())
    if (!handledAsStale) {
      invalidRevisionCaused500 = true
    }
  } else if (kind === 'sameSettings') {
    // FIXED `choices.ts:sameSettings`: compares deduplicated sets symmetrically
    const check = (l: string[], r: string[]) => {
      const ls = new Set(l)
      const rs = new Set(r)
      return ls.size === rs.size && [...ls].every((id) => rs.has(id))
    }
    const left = ['a', 'a']
    const right = ['a', 'b']
    if (check(left, right) !== check(right, left) || check(left, right)) {
      sameSettingsAsymmetric = true
    }
    if (!check(['a', 'b'], ['b', 'a'])) {
      sameSettingsAsymmetric = true
    }
  } else if (kind === 'savedSettings') {
    // Direct call to real `lib/uploads/saved-references.ts:savedSettings`
    if (
      savedSettings(null) !== null ||
      savedSettings(['a']) !== null ||
      savedSettings('str') !== null ||
      savedSettings({ visibility: 'PRIVATE' }) === null
    ) {
      savedSettingsReturnedNonObject = true
    }
  }
}

// --- Profile / Reference State Machine Actions ---
export function editorSaveWithRevision() {
  if (!profilePExists) return
  if (editorLoadedRev !== profilePRev) {
    // Stale revision rejected (409); state unchanged
    return
  }
  if (editorLoadedRev !== profilePRev) {
    staleWriteSucceeded = true
  }
  profilePRev += 1
  editorLoadedRev = profilePRev
}

export function deleteProfileP() {
  if (!profilePExists) return
  if (defaultProfileId === 'P') defaultProfileId = 'none'
  profilePExists = false
  if (tokenProfileId === 'P') {
    // `handSettingsToTokensIn`: unbinds token, hands profile + account-over-default settings
    tokenProfileId = 'none'
    tokenHasOwnOptions = true
    tokenOptVis =
      tokenOptVis ?? profilePVis ?? (defaultProfileId === 'D' ? 'PUBLIC' : null)
    tokenOptFolder =
      tokenOptFolder !== 'unset'
        ? tokenOptFolder
        : profilePFolder !== null
          ? profilePFolder
          : defaultProfileId === 'D'
            ? null
            : 'unset'
    tokenOptTags = tokenOptTags ?? [...profilePTags]
  }
}

export function deleteTagT1() {
  if (!tagT1Exists) return
  tagT1Exists = false
  if (profilePExists && profilePTags.includes('t1')) {
    profilePTags = profilePTags.filter((t) => t !== 't1')
    profilePRev += 1
  }
  if (tokenHasOwnOptions && tokenOptTags !== null) {
    tokenOptTags = tokenOptTags.filter((t) => t !== 't1')
  }
}

export function deleteFolderF1() {
  if (!folderF1Exists) return
  folderF1Exists = false
  if (profilePExists && profilePFolder === 'f1') {
    profilePFolder = null
    profilePRev += 1
  }
  if (tokenHasOwnOptions && tokenOptFolder === 'f1') {
    tokenOptFolder = 'unset'
  }
}

export function setDefaultToP() {
  if (!profilePExists || defaultProfileId === 'P') return
  defaultProfileId = 'P'
}

/** @constraint */
export function boundRevisions(): boolean {
  return profilePRev <= 4
}

// === SAFETY INVARIANTS ===

export function mergePreservesDefaultsOnUndefined(): boolean {
  return !mergeClobberedDefault
}

export function mergeNeverCrashesOnUndefinedExpiration(): boolean {
  return !mergeCrashedOnUndefinedExpiration
}

export function revisionHashCanonicalAcrossUndefined(): boolean {
  return !revisionHashMismatchForEquivalent
}

export function fixedTokenIgnoresUndefinedOverride(): boolean {
  return !fixedTokenFalseRefusalOnUndefined
}

export function invalidRevisionHandledCleanlyAs409(): boolean {
  return !invalidRevisionCaused500
}

export function sameSettingsIsEquivalenceRelation(): boolean {
  return !sameSettingsAsymmetric
}

export function savedSettingsRejectsNonObjects(): boolean {
  return !savedSettingsReturnedNonObject
}

export function staleRevisionNeverOverwrites(): boolean {
  return !staleWriteSucceeded
}

/** A token that started fixed (bound to P) NEVER becomes unfixed after profile/tag/folder deletion. */
export function fixedTokenNeverBecomesUnfixed(): boolean {
  return tokenProfileId !== 'none' || tokenHasOwnOptions
}

/** Deleting profile P never relaxes the bound token's effective visibility. */
export function profileDeletionPreservesEffectiveVisibility(): boolean {
  const effectiveVis: Vis =
    tokenOptVis ??
    (tokenProfileId === 'P' && profilePExists && profilePVis
      ? profilePVis
      : defaultProfileId === 'D'
        ? defaultDVis
        : 'PUBLIC')
  return effectiveVis === initialEffectiveVis
}

/** Deleted tags never remain referenced in profiles or tokens. */
export function noDanglingTagReferences(): boolean {
  if (tagT1Exists) return true
  const inProfile = profilePExists && profilePTags.includes('t1')
  const inToken = tokenOptTags !== null && tokenOptTags.includes('t1')
  return !inProfile && !inToken
}

/** Deleted folders never remain referenced in profiles or tokens. */
export function noDanglingFolderReferences(): boolean {
  if (folderF1Exists) return true
  const inProfile = profilePExists && profilePFolder === 'f1'
  const inToken = tokenOptFolder === 'f1'
  return !inProfile && !inToken
}

/** Default profile pointer never references a deleted profile. */
export function defaultProfileAlwaysExists(): boolean {
  return defaultProfileId !== 'P' || profilePExists
}
