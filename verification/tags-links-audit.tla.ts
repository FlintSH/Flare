/**
 * Formal model of:
 * 1. `lib/links/service.ts`: concurrent `createCustomLink` (case-insensitive
 *    uniqueness under `lockShortCode`), `deleteOwnShortLink`, and `followShortLink`
 *    (catching Prisma `P2025` -> 404 / `null` instead of throwing 500).
 * 2. `lib/tags/{service,manage,ocr}.ts`: `excluded` flag preservation against
 *    OCR auto-tagging, manual re-add clearing `excluded`, normalized tag name
 *    uniqueness per user, and `deleteTag` cleaning up upload profiles under
 *    `lockUploadProfiles`.
 * 3. `lib/audit/{index,retention,sanitize}.ts`: `tryLockAuditRetention`
 *    single-runner exclusion, retention cutoff safety, `sanitizeAuditDetails`
 *    directly imported from production code, and events that say they came
 *    through an agent only when they did: `inRequest` captures that as an event
 *    is recorded, because `drainDeferred` may write it for another request.
 */
import { sanitizeAuditDetails } from '../lib/audit/sanitize'

// Independent subsystem selector so TLC explores S1 + S2 + S3 instead of S1 * S2 * S3.
type Mode = 'init' | 'links' | 'tags' | 'audit'
let mode: Mode = 'init'

export const selectMode = (next: 'links' | 'tags' | 'audit') => {
  if (mode !== 'init') return
  mode = next
}

// --- Part 1: Short links (`lib/links/service.ts`) ---
type CaseVariant = 'Docs' | 'docs'

let linkExists = true
let linkClicks = 0
let customCodes: CaseVariant[] = []
let shortCodeLock: 'c1' | 'c2' | null = null
let c1Done = false
let c2Done = false

// Two concurrent owners/callers interleaving check-then-act on one short link.
let del1Checked = false
let del2Checked = false
let followRead = false
let lastDeleteStatus: 0 | 204 | 404 | 500 = 0
let lastFollowOutcome: 'none' | 'redirect' | 'not_found' | 'error' = 'none'

// Case-insensitive custom code creation under `lockShortCode`.
export const createCustomLink = (who: 'c1' | 'c2', code: CaseVariant) => {
  if (mode !== 'links') return
  if ((who === 'c1' && c1Done) || (who === 'c2' && c2Done)) return
  if (shortCodeLock !== null) return
  shortCodeLock = who
  const lower = code.toLowerCase()
  const taken = customCodes.some((c) => c.toLowerCase() === lower)
  if (!taken) {
    customCodes = [...customCodes, code]
  }
  shortCodeLock = null
  if (who === 'c1') c1Done = true
  else c2Done = true
}

export const deleteLinkCheck = (who: 'd1' | 'd2') => {
  if (mode !== 'links' || !linkExists) return
  if (who === 'd1') {
    if (del1Checked) return
    del1Checked = true
  } else {
    if (del2Checked) return
    del2Checked = true
  }
}

// Fixed `deleteOwnShortLink`: catches Prisma P2025 and throws ShortLinkError(404).
export const deleteLinkCommit = (who: 'd1' | 'd2') => {
  if (mode !== 'links') return
  if (who === 'd1') {
    if (!del1Checked) return
    del1Checked = false
  } else {
    if (!del2Checked) return
    del2Checked = false
  }
  if (!linkExists) {
    lastDeleteStatus = 404
    return
  }
  linkExists = false
  lastDeleteStatus = 204
}

export const followLinkRead = () => {
  if (mode !== 'links' || followRead || !linkExists) return
  followRead = true
}

// Fixed `followShortLink`: catches Prisma P2025 and returns null.
export const followLinkIncrement = () => {
  if (mode !== 'links' || !followRead) return
  followRead = false
  if (!linkExists) {
    lastFollowOutcome = 'not_found'
    return
  }
  if (linkClicks < 1) linkClicks += 1
  lastFollowOutcome = 'redirect'
}

// --- Part 2: Tags (`lib/tags/service.ts`, `manage.ts`, `ocr.ts`) ---
let tagExists = true
let tagNames: string[] = ['receipts']
let fileTag: 'none' | 'tagged' | 'excluded' = 'none'
let lastTagActor: 'none' | 'manual' | 'ocr' = 'none'
let profileHasTag = true

export const createTag = (raw: 'Receipts' | 'receipts' | 'Invoices') => {
  if (mode !== 'tags') return
  const key = raw.trim().toLowerCase()
  // Unique constraint `@@unique([userId, normalizedName])`.
  if (tagNames.includes(key)) return
  tagNames = [...tagNames, key]
}

export const manualTagChange = (action: 'add' | 'remove') => {
  if (mode !== 'tags' || !tagExists) return
  fileTag = action === 'remove' ? 'excluded' : 'tagged'
  lastTagActor = 'manual'
}

export const ocrAutoTag = () => {
  if (mode !== 'tags' || !tagExists) return
  // `createMany({ skipDuplicates: true })` never overwrites an existing row.
  if (fileTag === 'none') {
    fileTag = 'tagged'
  }
  lastTagActor = 'ocr'
}

export const deleteTag = () => {
  if (mode !== 'tags' || !tagExists) return
  // Under `lockUploadProfiles`, tag deletion + file-tag cascade + saved profile
  // cleanup run in one transaction.
  tagExists = false
  tagNames = tagNames.filter((n) => n !== 'receipts')
  fileTag = 'none'
  lastTagActor = 'none'
  profileHasTag = false
}

// --- Part 3: Audit log (`lib/audit/{index,retention,sanitize}.ts`) ---
type Pruner = 'p1' | 'p2'
let retentionLock: Pruner | null = null
let activePruners = 0
let oldEventExists = true
let freshEventExists = true
let sanitizeOk = true

export const acquireRetention = (p: Pruner) => {
  if (mode !== 'audit' || retentionLock !== null) return
  retentionLock = p
  activePruners += 1
}

export const pruneStep = (p: Pruner) => {
  if (mode !== 'audit' || retentionLock !== p) return
  oldEventExists = false
  activePruners -= 1
  retentionLock = null
}

type Via = 'mcp' | 'nobody'
// Events of finished requests that wait to be written, each with who sent the
// request and what `inRequest` captured of it.
let waitingEvents: { from: 'agent' | 'browser'; via: Via }[] = []
// The request whose event started the write (`deferred.draining`).
let drainStartedBy: 'nobody' | 'agent' | 'browser' = 'nobody'
let mislabelledEvent = false

export const recordEventLater = (from: 'agent' | 'browser') => {
  if (mode !== 'audit' || waitingEvents.length >= 2) return
  // Absence is captured too.
  const via = from === 'agent' ? 'mcp' : 'nobody'
  waitingEvents = [...waitingEvents, { from, via }]
  if (drainStartedBy === 'nobody') drainStartedBy = from
}

export const drainDeferred = () => {
  if (drainStartedBy === 'nobody') return
  for (const { from, via } of waitingEvents)
    if ((via === 'mcp') !== (from === 'agent')) mislabelledEvent = true
  waitingEvents = []
  drainStartedBy = 'nobody'
}

export const checkAuditSanitize = (
  inputCase: 'invalidDate' | 'nonFiniteArray' | 'secretField' | 'agentCall'
) => {
  if (mode !== 'audit') return
  if (inputCase === 'invalidDate') {
    const out = sanitizeAuditDetails({ expiresAt: new Date(NaN) })
    if ('expiresAt' in out) sanitizeOk = false
  } else if (inputCase === 'nonFiniteArray') {
    const out = sanitizeAuditDetails({
      roleIds: [1, NaN, Infinity, -Infinity, 'r1'],
    })
    const arr = out.roleIds as unknown[]
    if (
      !Array.isArray(arr) ||
      arr.some((v) => typeof v === 'number' && !Number.isFinite(v))
    )
      sanitizeOk = false
  } else if (inputCase === 'agentCall') {
    // The client chooses its name, and an argument can hold a secret.
    const out = sanitizeAuditDetails({
      agent: 'Claude\nCode',
      tool: 'save_api_token',
      arguments: { new_secret: true },
      secret_url: 'https://flare.example/api/mcp/transfer/secret',
    })
    if (
      JSON.stringify(out) !== '{"agent":"Claude Code","tool":"save_api_token"}'
    )
      sanitizeOk = false
  } else {
    const out = sanitizeAuditDetails({
      password: 'secret',
      token: 'secret',
      reason: 'ok',
    })
    if ('password' in out || 'token' in out || out.reason !== 'ok')
      sanitizeOk = false
  }
}

// --- Invariants ---

/** Concurrent delete/follow races on short links never produce 500 or increment clicks on a deleted link.
 * @always
 */
export const noUnhandledLink500 = (before: {
  linkExists: boolean
  linkClicks: number
}) =>
  lastDeleteStatus !== 500 &&
  lastFollowOutcome !== 'error' &&
  (linkClicks === before.linkClicks || before.linkExists)

/** Custom short codes are unique case-insensitively across concurrent creates. */
export const customCodesCaseInsensitiveUnique = () => {
  for (let i = 0; i < customCodes.length; i++) {
    for (let j = i + 1; j < customCodes.length; j++) {
      if (customCodes[i].toLowerCase() === customCodes[j].toLowerCase())
        return false
    }
  }
  return true
}

/** Normalized tag names remain unique per user. */
export const tagNamesUnique = () => new Set(tagNames).size === tagNames.length

/** Deleting a tag leaves no dangling profile reference or file-tag row. */
export const deletedTagCleanlyRemoved = () =>
  tagExists || (!profileHasTag && fileTag === 'none')

/** OCR auto-tagging never re-attaches a tag that the user explicitly excluded. */
/** @always */
export const ocrNeverOverridesExcluded = (before: {
  fileTag: typeof fileTag
}) =>
  !(
    before.fileTag === 'excluded' &&
    fileTag === 'tagged' &&
    lastTagActor === 'ocr'
  )

/** At most one retention pruner runs at a time, and events inside retention are never pruned. */
export const retentionSafe = () => activePruners <= 1 && freshEventExists

/** An event is an agent's exactly when an agent's request recorded it, whoever's drain writes it. */
export const agentEventsSaySo = () => !mislabelledEvent

/** `sanitizeAuditDetails` never throws on invalid Dates and strips non-finite numbers and unallowlisted keys. */
export const auditSanitizeSafe = () => sanitizeOk
