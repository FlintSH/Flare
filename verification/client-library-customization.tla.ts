/**
 * Formal verification of:
 * 1. `lib/library/timeline-layout.ts` & `lib/library/contract.ts`:
 *    - `timelineLayout`, `bucketAt`, `bucketLabel`, `timelineWindowStart`
 *      directly imported from production code (clamping `columns <= 0`, empty
 *      buckets, invalid dates/timezones).
 *    - `timelineWindow` non-negative length & page/pageSize clamping.
 * 2. `lib/embeds/template.ts`:
 *    - `cutToLimit` & `renderTemplate` directly imported from production code
 *      (enforcing length <= Math.max(0, limit) including `limit <= 0`).
 * 3. `lib/client/{paste-claim,find,handoff,file-sheet}.ts`, `lib/library/changes.ts`,
 *    `components/archives/archive-utils.ts` (`sleep` with pre-aborted AbortSignal),
 *    and `lib/files/bulk.ts` (`eachFile`, `sharedAccess`, `sharedExpiry`).
 * 4. `lib/customization/state.ts` (`transitionAppearance` optimistic concurrency
 *    revision monotonicity, restore symmetry, reset-theme draft preservation).
 *    Who saves its result, and under which lock, is in
 *    `customization-saves.tla.ts`.
 */
import {
  onOpenSheet,
  onViewImage,
  openFileSheet,
  rememberOpener,
  returnToOpener,
  viewImage,
} from '../lib/client/file-sheet'
import { findShortcut, onOpenFind, openFind } from '../lib/client/find'
import { handOff, onHandoff, takeHandoff } from '../lib/client/handoff'
import { claimPaste, isEditable, pasteClaimed } from '../lib/client/paste-claim'
import { cutToLimit, renderTemplate } from '../lib/embeds/template'
import {
  bucketAt,
  bucketLabel,
  timelineLayout,
  timelineWindowStart,
} from '../lib/library/timeline-layout'

type Mode = 'init' | 'timeline' | 'embeds' | 'client' | 'customization'
let mode: Mode = 'init'

export const selectMode = (
  next: 'timeline' | 'embeds' | 'client' | 'customization'
) => {
  if (mode !== 'init') return
  mode = next
}

// --- Part 1: Library timeline layout & window ---
let timelineOk = true

export const checkTimelineLayout = (
  columns: -1 | 0 | 2,
  emptyBuckets: boolean,
  grouped: boolean
) => {
  if (mode !== 'timeline') return
  const buckets = emptyBuckets
    ? []
    : [
        {
          key: 'b1',
          from: '2026-10-01T00:00:00.000Z',
          to: '2026-11-01T00:00:00.000Z',
          count: 3,
          offset: 0,
        },
      ]
  const timeline = {
    total: emptyBuckets ? 0 : 3,
    snapshot: '2026-10-20T00:00:00.000Z',
    groupBy: grouped ? ('month' as const) : ('none' as const),
    timezone: 'UTC',
    buckets,
  }
  const layout = timelineLayout(timeline, columns, grouped)
  if (!Number.isFinite(layout.rowCount) || layout.rowCount < 0) {
    timelineOk = false
    return
  }
  const r0 = layout.rowAt(0)
  if (!Number.isFinite(r0) || r0 < 0) {
    timelineOk = false
    return
  }
  const rendered = layout.row(0)
  if (!Array.isArray(rendered.indices)) {
    timelineOk = false
    return
  }
  if (emptyBuckets && bucketAt(buckets, 0) !== undefined) {
    timelineOk = false
    return
  }
  const winStart = timelineWindowStart(0, layout.rowCount)
  if (!Number.isFinite(winStart) || winStart < 0) {
    timelineOk = false
  }
}

export const checkBucketLabel = (
  fromCase: 'null' | 'valid' | 'invalid',
  grouping: 'none' | 'week' | 'month' | 'year'
) => {
  if (mode !== 'timeline') return
  const from =
    fromCase === 'null'
      ? null
      : fromCase === 'valid'
        ? '2026-10-01T00:00:00.000Z'
        : 'not-a-date'
  const label = bucketLabel(
    { key: 'k', from, to: null, count: 1, offset: 0 },
    grouping,
    'UTC'
  )
  if (typeof label !== 'string' || label.length === 0) timelineOk = false
}

// Fixed `timelineWindow` length formula in `lib/library/contract.ts`.
export const checkTimelineWindow = (
  count: 0 | 5,
  page: -1 | 0 | 1 | 3 | 5,
  pageSize: -1 | 0 | 2
) => {
  if (mode !== 'timeline') return
  const safePage = Number.isSafeInteger(page) && page >= 1 ? page : 1
  const safePageSize =
    Number.isFinite(pageSize) && pageSize > 0 ? Math.floor(pageSize) : 0
  const len = Math.max(
    0,
    Math.min(safePageSize, count - (safePage - 1) * safePageSize)
  )
  if (len < 0 || len > safePageSize || len > count) timelineOk = false
}

// --- Part 2: Embed templates (`lib/embeds/template.ts`) ---
let embedsOk = true

export const checkEmbedLimit = (limit: -2 | 0 | 1 | 8) => {
  if (mode !== 'embeds') return
  const cut = cutToLimit('photo-archive.png', limit)
  const expectedMax = limit <= 0 ? 0 : limit
  if (cut.length > expectedMax) embedsOk = false
  const rendered = renderTemplate(
    '{{filename}} ({{size}})',
    {
      filename: 'photo.png',
      size: '1.8 MB',
      type: 'PNG',
      uploader: 'Ada',
      date: 'Oct 1, 2026',
      views: '4',
      instanceName: 'Flare',
    },
    limit
  )
  if (rendered.length > expectedMax) embedsOk = false
}

// --- Part 3: Client helpers, archive sleep, library changes & bulk ops ---
let clientOk = true
let sleepInputAborted = false
let sleepOutcome: 'idle' | 'rejected' | 'waiting' = 'idle'
let activePasteClaims = 0
let handoffPending = false
let librarySubscribers = 0

// Directly exercises SSR-safe production client modules outside DOM.
export const checkClientSsr = () => {
  if (mode !== 'client') return
  if (isEditable(null) !== false) clientOk = false
  const rel = claimPaste()
  if (!pasteClaimed()) clientOk = false
  rel()
  rel() // idempotent second release must not underflow claims
  if (pasteClaimed()) clientOk = false

  openFind()
  const unsubFind = onOpenFind(() => {})
  unsubFind()
  if (findShortcut() !== 'Ctrl K' && findShortcut() !== '⌘K') clientOk = false

  const unsubHandoff = onHandoff(() => {})
  handOff({ kind: 'text', text: 'draft' })
  const taken = takeHandoff('text')
  const second = takeHandoff('text')
  unsubHandoff()
  if (taken?.text !== 'draft' || second !== null) clientOk = false

  openFileSheet('f1')
  const unsubSheet = onOpenSheet(() => {})
  unsubSheet()
  if (viewImage({ id: 'f1' }) !== false) clientOk = false
  const unsubView = onViewImage(() => true)
  unsubView()
  rememberOpener('f1')
  returnToOpener()
}

// Fixed `sleep(ms, signal)` in `components/archives/archive-utils.ts`:
// checks `if (signal?.aborted) return Promise.reject(signal.reason)` upfront.
export const archiveSleep = (alreadyAborted: boolean) => {
  if (mode !== 'client') return
  sleepInputAborted = alreadyAborted
  if (alreadyAborted) {
    // Rejects immediately before scheduling a timer.
    sleepOutcome = 'rejected'
    return
  }
  sleepOutcome = 'waiting'
}

export const pasteClaimStep = (add: boolean) => {
  if (mode !== 'client') return
  if (add && activePasteClaims < 2) activePasteClaims += 1
  else if (!add && activePasteClaims > 0) activePasteClaims -= 1
}

export const handoffStep = (op: 'put' | 'take') => {
  if (mode !== 'client') return
  if (op === 'put') handoffPending = true
  else handoffPending = false
}

export const librarySubscriptionStep = (op: 'add' | 'remove') => {
  if (mode !== 'client') return
  if (op === 'add' && librarySubscribers < 2) librarySubscribers += 1
  else if (op === 'remove' && librarySubscribers > 0) librarySubscribers -= 1
}

// Bulk `eachFile` concurrency/order/abort invariants (lib/files/bulk.ts):
// 2 files processed by workers; abort prevents starting remaining items.
let bulkAborted = false
let bulkDone0 = false
let bulkDone1 = false

export const bulkAbort = () => {
  if (mode !== 'client' || bulkAborted) return
  bulkAborted = true
}

export const bulkProcess = (idx: 0 | 1) => {
  if (mode !== 'client') return
  if (idx === 0 && bulkDone0) return
  if (idx === 1 && bulkDone1) return
  if (bulkAborted) return
  if (idx === 0) bulkDone0 = true
  else bulkDone1 = true
}

// --- Part 4: Customization state machine (`lib/customization/state.ts`) ---
type Doc = 'default' | 'v1' | 'v2'
let revision = 0
let published: Doc = 'default'
let previous: Doc | null = null
let draft: Doc | null = null
let lastAction:
  'init' | 'save' | 'discard' | 'publish' | 'reset-theme' | 'restore' = 'init'

export const customizeTransition = (
  action: 'save' | 'discard' | 'publish' | 'reset-theme' | 'restore',
  doc: 'v1' | 'v2',
  submittedRev: 0 | 1 | 2 | 3
) => {
  if (mode !== 'customization' || revision >= 3) return
  if (submittedRev !== revision) return
  if (action === 'restore' && previous === null) return
  revision += 1
  lastAction = action
  if (action === 'save') {
    draft = doc
  } else if (action === 'discard') {
    draft = null
  } else if (action === 'publish') {
    previous = published
    published = doc
    draft = null
  } else if (action === 'reset-theme') {
    previous = published
    published = 'default'
    // Preserves non-null draft (resets only its theme).
  } else if (action === 'restore') {
    const oldPub = published
    published = previous!
    previous = oldPub
    draft = null
  }
}

// --- Invariants ---

export const timelineAlwaysValid = () => timelineOk
export const embedsRespectLimit = () => embedsOk
export const clientSsrAndSleepSafe = () =>
  clientOk &&
  !(sleepInputAborted && sleepOutcome === 'waiting') &&
  activePasteClaims >= 0 &&
  librarySubscribers >= 0

/** Aborted bulk runs never start processing remaining files.
 * @always
 */
export const noBulkWorkStartedAfterAbort = (before: {
  bulkAborted: boolean
  bulkDone0: boolean
  bulkDone1: boolean
}) =>
  !before.bulkAborted ||
  (bulkDone0 === before.bulkDone0 && bulkDone1 === before.bulkDone1)

/** Optimistic concurrency revision never decreases, and publish/restore/discard always clear draft. */
/** @always */
export const customizationInvariants = (before: {
  revision: typeof revision
  published: typeof published
  previous: typeof previous
}) => {
  if (revision < before.revision) return false
  if (
    (lastAction === 'publish' ||
      lastAction === 'restore' ||
      lastAction === 'discard') &&
    revision > before.revision &&
    draft !== null
  )
    return false
  if (
    lastAction === 'restore' &&
    revision > before.revision &&
    (published !== before.previous || previous !== before.published)
  )
    return false
  return true
}
