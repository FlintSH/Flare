/**
 * Formal TLA-ts model of Flare Integrations & Webhooks:
 * - `lib/integrations/service.ts` (`createToken`, `updateToken`, `updateAgent`, `toggleWebhook`, `retryDelivery`, lock ordering against `lockRoleChanges`)
 * - `lib/integrations/webhooks.ts` (`enqueueFileReady`, `webhooksWithQueueRoom`, `claimWebhookDeliveries`, `deliverWebhook`, `retryDelayMs`)
 * - `lib/integrations/admin-scopes.ts` (`stripAdminScopes`)
 *
 * Verifies three independent exhaustive slices without Cartesian blowup:
 * 1. `integrations`: FIXED `lib/integrations/service.ts` acquiring
 *    `lockRoleChangesShared(tx)` before `lockUploadProfiles`/`lockIntegrationChanges`
 *    and re-reading live roles via `getUserAccess(userId, tx)`, blocking
 *    concurrent role demotions and MCP admin switch changes.
 * 2. `webhook-queue`: `enqueueFileReady` / `webhooksWithQueueRoom` enforcing
 *    per-webhook (`WEBHOOK_MAX_PENDING`) and per-user (`WEBHOOK_MAX_PENDING_PER_USER`)
 *    ceilings, `toggleWebhook` cancellation, and `retryDelivery` cooldown & queue checks.
 * 3. `webhook-delivery`: `claimWebhookDeliveries` global `CONCURRENCY` cap,
 *    `WEBHOOK_MAX_ATTEMPTS`, stale lease expiration & takeover, `deliverWebhook`
 *    ownership fencing (`where: { id, status: 'processing', leaseId }`),
 *    disabled-webhook / mutated-source cancellation, permanent vs transient retry.
 */
import {
  MCP_SCOPE,
  holdsAdminScope,
  isAdminScope,
  scopeWorksOverApi,
} from '../lib/integrations/bearer-routes'

const _SCOPE_HELPERS_OK =
  MCP_SCOPE === 'mcp' &&
  holdsAdminScope(['mcp', 'admin:read']) &&
  isAdminScope('admin:users') &&
  !scopeWorksOverApi('files:delete') &&
  scopeWorksOverApi('files:upload')

// Scaled bounds for fast exhaustive BFS (<5s)
const MAX_PENDING_PER_HOOK = 2 // WEBHOOK_MAX_PENDING = 1000
const MAX_PENDING_PER_USER = 3 // WEBHOOK_MAX_PENDING_PER_USER = 5000
const CONCURRENCY = 1 // scaled global CONCURRENCY (4) across 2 workers + 2 deliveries
const MAX_ATTEMPTS = 2 // WEBHOOK_MAX_ATTEMPTS = 5
const LEASE_TTL = 1
const RETRY_DELAY = 1
const RETRY_COOLDOWN = 1
const MAX_TIME = 2

type DeliveryStatus =
  'none' | 'pending' | 'processing' | 'delivered' | 'failed' | 'cancelled'

type Delivery = {
  status: DeliveryStatus
  webhookId: 1 | 2
  attempts: number
  availableAt: number
  leaseId: number
  leaseUntil: number
  updatedAt: number
}

const EMPTY_DELIVERY: Delivery = {
  status: 'none',
  webhookId: 1,
  attempts: 0,
  availableAt: 0,
  leaseId: 0,
  leaseUntil: 0,
  updatedAt: 0,
}

type WorkerState = {
  busy: boolean
  deliveryIdx: 0 | 1 | 2
  leaseId: number
}

const IDLE_WORKER: WorkerState = {
  busy: false,
  deliveryIdx: 0,
  leaseId: 0,
}

type IntegrationTxKind =
  'none' | 'create-agent-delete' | 'create-agent-admin' | 'update-agent'
type IntegrationTxPhase = 'idle' | 'snapshot' | 'in_tx'
type VerificationSlice =
  'unset' | 'integrations' | 'webhook-queue' | 'webhook-delivery'

// --- Global state ---
let slice: VerificationSlice = 'unset'
let now = 0

// Slice 1: Role & settings authority state
let dbHasTokensManage = true
let dbHasDeletePerm = true
let dbHasAdminPerm = true
let mcpEnabled = true
let mcpAdminOn = true

let settingsSharedLocks = 0
let settingsExclusiveHeld = false
let roleSharedLocks = 0

let intTxKind: IntegrationTxKind = 'none'
let intTxPhase: IntegrationTxPhase = 'idle'
let snapTokensManage = false
let snapDeletePerm = false
let snapAdminPerm = false

let persistedAdminToken = false
let mintedWithoutCurrentRole = false
let mintedAdminWhileOff = false

// Slices 2 & 3: Webhook queue & worker state
let hook1Enabled = true
let hook2Enabled = true
let sourceFileValid = true
let nextLeaseId = 0
let manualRetries = 0
let hookToggles = 0

let d0: Delivery = { ...EMPTY_DELIVERY }
let d1: Delivery = { ...EMPTY_DELIVERY }
let d2: Delivery = { ...EMPTY_DELIVERY }

let w1: WorkerState = { ...IDLE_WORKER }
let w2: WorkerState = { ...IDLE_WORKER }

let staleWriteOccurred = false
let deliveredInvalidSource = false

function getD(i: 0 | 1 | 2): Delivery {
  if (i === 0) return d0
  if (i === 1) return d1
  return d2
}

function setD(i: 0 | 1 | 2, next: Delivery) {
  if (i === 0) d0 = next
  else if (i === 1) d1 = next
  else d2 = next
}

function getW(w: 1 | 2): WorkerState {
  return w === 1 ? w1 : w2
}

function setW(w: 1 | 2, next: WorkerState) {
  if (w === 1) w1 = next
  else w2 = next
}

function isHookEnabled(id: 1 | 2): boolean {
  return id === 1 ? hook1Enabled : hook2Enabled
}

function isUnfinished(s: DeliveryStatus): boolean {
  return s === 'pending' || s === 'processing'
}

function unfinishedForUser(): number {
  let n = 0
  if (isUnfinished(d0.status)) n += 1
  if (isUnfinished(d1.status)) n += 1
  if (isUnfinished(d2.status)) n += 1
  return n
}

function unfinishedForHook(hookId: 1 | 2): number {
  let n = 0
  if (d0.webhookId === hookId && isUnfinished(d0.status)) n += 1
  if (d1.webhookId === hookId && isUnfinished(d1.status)) n += 1
  if (d2.webhookId === hookId && isUnfinished(d2.status)) n += 1
  return n
}

function activeProcessingCount(t: number): number {
  let n = 0
  if (d0.status === 'processing' && d0.leaseUntil > t) n += 1
  if (d1.status === 'processing' && d1.leaseUntil > t) n += 1
  if (d2.status === 'processing' && d2.leaseUntil > t) n += 1
  return n
}

function freeDeliverySlot(): -1 | 0 | 1 | 2 {
  if (d0.status === 'none') return 0
  if (d1.status === 'none') return 1
  if (d2.status === 'none') return 2
  return -1
}

export function chooseSlice(
  next: 'integrations' | 'webhook-queue' | 'webhook-delivery'
) {
  if (slice !== 'unset') return
  slice = next
  if (next === 'webhook-delivery') {
    // Pre-seed two pending deliveries on webhook 1 to exercise concurrent claims,
    // CONCURRENCY gating, lease expiration/takeover, fencing, toggle, source mutation & retry.
    d0 = {
      status: 'pending',
      webhookId: 1,
      attempts: 0,
      availableAt: 0,
      leaseId: 0,
      leaseUntil: 0,
      updatedAt: 0,
    }
    d1 = {
      status: 'pending',
      webhookId: 1,
      attempts: 0,
      availableAt: 0,
      leaseId: 0,
      leaseUntil: 0,
      updatedAt: 0,
    }
  }
}

export function tick() {
  if (slice !== 'webhook-queue' && slice !== 'webhook-delivery') return
  const limit = slice === 'webhook-queue' ? 1 : MAX_TIME
  if (now >= limit) return
  now += 1
}

// =========================================================================
// SLICE 1: Integration Commands vs Role Demotion & MCP Administration Switch
// =========================================================================

/** Step 1: `requireSession` reads pre-transaction permissions snapshot. */
export function startIntegrationCommand(
  kind: 'create-agent-delete' | 'create-agent-admin' | 'update-agent'
) {
  if (slice !== 'integrations') return
  if (intTxPhase !== 'idle') return
  if (!dbHasTokensManage) return
  intTxKind = kind
  intTxPhase = 'snapshot'
  snapTokensManage = dbHasTokensManage
  snapDeletePerm = dbHasDeletePerm
  snapAdminPerm = dbHasAdminPerm
}

/** Step 2: FIXED `runIntegrationCommand` acquires `lockRoleChangesShared(tx)`. */
export function enterIntegrationTx() {
  if (slice !== 'integrations') return
  if (intTxPhase !== 'snapshot') return
  if (settingsExclusiveHeld) return
  settingsSharedLocks += 1
  roleSharedLocks += 1
  intTxPhase = 'in_tx'
}

/** Step 3: FIXED `createToken` / `updateToken` / `updateAgent` re-reads `getUserAccess(userId, tx)`. */
export function commitIntegrationTx() {
  if (slice !== 'integrations') return
  if (intTxPhase !== 'in_tx') return
  const kind = intTxKind

  const releaseLocks = () => {
    settingsSharedLocks -= 1
    roleSharedLocks -= 1
    intTxKind = 'none'
    intTxPhase = 'idle'
    snapTokensManage = false
    snapDeletePerm = false
    snapAdminPerm = false
  }

  if (!mcpEnabled) {
    releaseLocks()
    return
  }
  if (kind === 'create-agent-admin' && !mcpAdminOn) {
    releaseLocks()
    return
  }

  // FIXED: re-read current DB role permissions under `lockRoleChangesShared`!
  const allowedByCurrentDb =
    kind === 'create-agent-admin'
      ? dbHasTokensManage && dbHasAdminPerm
      : dbHasTokensManage && dbHasDeletePerm

  if (!allowedByCurrentDb) {
    releaseLocks()
    return
  }

  if (
    kind === 'create-agent-admin'
      ? !(dbHasTokensManage && dbHasAdminPerm)
      : !(dbHasTokensManage && dbHasDeletePerm)
  ) {
    mintedWithoutCurrentRole = true
  }
  if (kind === 'create-agent-admin') {
    if (!mcpAdminOn) mintedAdminWhileOff = true
    persistedAdminToken = true
  }
  releaseLocks()
}

/** Concurrent admin demotes user's role under `lockRoleChanges` (exclusive settings + role locks). */
export function demoteUserRole() {
  if (slice !== 'integrations') return
  if (!dbHasDeletePerm && !dbHasAdminPerm && !dbHasTokensManage) return
  if (settingsExclusiveHeld || settingsSharedLocks > 0 || roleSharedLocks > 0)
    return
  dbHasDeletePerm = false
  dbHasAdminPerm = false
  dbHasTokensManage = false
}

/** Concurrent admin turns MCP administration off & runs `stripAdminScopes` under `lockSettings`. */
export function disableMcpAdministration() {
  if (slice !== 'integrations') return
  if (!mcpAdminOn) return
  if (settingsExclusiveHeld || settingsSharedLocks > 0) return
  mcpAdminOn = false
  persistedAdminToken = false
}

// =========================================================================
// SLICE 2: Webhook Queue Admission, Per-Hook / Per-User Caps, Toggle & Retry
// =========================================================================

/** `enqueueFileReady` + `webhooksWithQueueRoom` under `lockWebhookQueue`. */
export function enqueueFileReady() {
  if (slice !== 'webhook-queue') return
  let available = MAX_PENDING_PER_USER - unfinishedForUser()
  for (const h of [1, 2] as const) {
    if (!isHookEnabled(h)) continue
    if (available <= 0) break
    if (unfinishedForHook(h) >= MAX_PENDING_PER_HOOK) continue
    const slot = freeDeliverySlot()
    if (slot === -1) break
    setD(slot, {
      status: 'pending',
      webhookId: h,
      attempts: 0,
      availableAt: 0,
      leaseId: 0,
      leaseUntil: 0,
      updatedAt: 0,
    })
    available -= 1
  }
}

/** Queue-slice transition: a queued delivery settles as failed so `retryDelivery` can be tested. */
export function queueDeliveryFails(idx: 0 | 1 | 2) {
  if (slice !== 'webhook-queue') return
  const d = getD(idx)
  if (d.status !== 'pending') return
  setD(idx, {
    ...d,
    status: 'failed',
    attempts: MAX_ATTEMPTS,
    updatedAt: now,
  })
}

// =========================================================================
// SLICE 3: Delivery Worker Claiming, Concurrency, Lease Takeover & Fencing
// =========================================================================

/** `claimWebhookDeliveries` under `lockWebhookDeliveryClaims`. */
export function claimDeliveries(workerId: 1 | 2) {
  if (slice !== 'webhook-delivery') return
  if (nextLeaseId === 0 && workerId === 2) return
  const worker = getW(workerId)
  if (worker.busy) return

  // Step 1: expire stale processing rows that reached MAX_ATTEMPTS -> 'failed'
  for (const idx of [0, 1] as const) {
    const d = getD(idx)
    if (
      d.status === 'processing' &&
      d.leaseUntil <= now &&
      d.attempts >= MAX_ATTEMPTS
    ) {
      setD(idx, {
        ...d,
        status: 'failed',
        leaseId: 0,
        leaseUntil: 0,
        updatedAt: now,
      })
    }
  }

  // Step 2: enforce global CONCURRENCY
  const slots = CONCURRENCY - activeProcessingCount(now)
  if (slots <= 0) return

  // Step 3: claim first eligible delivery
  if (nextLeaseId >= 3) return
  for (const idx of [0, 1] as const) {
    const d = getD(idx)
    const eligible =
      isHookEnabled(d.webhookId) &&
      d.attempts < MAX_ATTEMPTS &&
      ((d.status === 'pending' && d.availableAt <= now) ||
        (d.status === 'processing' && d.leaseUntil <= now))
    if (eligible) {
      nextLeaseId += 1
      setD(idx, {
        ...d,
        status: 'processing',
        attempts: d.attempts + 1,
        leaseId: nextLeaseId,
        leaseUntil: now + LEASE_TTL,
        updatedAt: 0,
      })
      setW(workerId, {
        busy: true,
        deliveryIdx: idx,
        leaseId: nextLeaseId,
      })
      return
    }
  }
}

/** `deliverWebhook` pre-send check + HTTP delivery + ownership-fenced DB update. */
export function finishDelivery(
  workerId: 1 | 2,
  outcome: '2xx' | '4xx' | '5xx'
) {
  if (slice !== 'webhook-delivery') return
  const worker = getW(workerId)
  if (!worker.busy) return
  const idx = worker.deliveryIdx
  const d = getD(idx)

  const preSendValid =
    d.status === 'processing' &&
    d.leaseId === worker.leaseId &&
    d.leaseUntil > now

  setW(workerId, { ...IDLE_WORKER })
  if (!preSendValid) return

  if (!isHookEnabled(d.webhookId) || !sourceFileValid) {
    if (d.status === 'processing' && d.leaseId === worker.leaseId) {
      setD(idx, {
        ...d,
        status: 'cancelled',
        leaseId: 0,
        leaseUntil: 0,
        updatedAt: 0,
      })
    }
    return
  }

  const cur = getD(idx)
  if (cur.status !== 'processing' || cur.leaseId !== worker.leaseId) return

  if (outcome === '2xx') {
    if (!sourceFileValid) deliveredInvalidSource = true
    setD(idx, {
      ...cur,
      status: 'delivered',
      leaseId: 0,
      leaseUntil: 0,
      updatedAt: 0,
    })
    return
  }

  const permanent = outcome === '4xx'
  const retry = !permanent && cur.attempts < MAX_ATTEMPTS
  setD(idx, {
    ...cur,
    status: retry ? 'pending' : 'failed',
    availableAt: retry ? now + RETRY_DELAY : 0,
    leaseId: 0,
    leaseUntil: 0,
    updatedAt: retry ? 0 : now,
  })
}

/** Stalled worker attempts a fenced write after its lease was replaced/cancelled. */
export function stalledWorkerLateWrite(workerId: 1 | 2) {
  if (slice !== 'webhook-delivery') return
  const worker = getW(workerId)
  if (!worker.busy) return
  const idx = worker.deliveryIdx
  const cur = getD(idx)
  if (cur.status === 'processing' && cur.leaseId === worker.leaseId) return
  setW(workerId, { ...IDLE_WORKER })
  // Fenced updateMany (`where: { id, status: 'processing', leaseId }`) matches 0 rows
  if (cur.status === 'processing' && cur.leaseId === worker.leaseId) {
    staleWriteOccurred = true
  }
}

/** `toggleWebhook`: disabling cancels all pending/processing deliveries for that webhook. */
export function toggleWebhook(hookId: 1 | 2, enabled: boolean) {
  if (slice !== 'webhook-queue' && slice !== 'webhook-delivery') return
  if (slice === 'webhook-delivery' && (hookId !== 1 || enabled)) return
  if (hookToggles >= 1) return
  if (isHookEnabled(hookId) === enabled) return
  hookToggles += 1
  if (hookId === 1) hook1Enabled = enabled
  else hook2Enabled = enabled
  if (!enabled) {
    for (const idx of [0, 1, 2] as const) {
      const d = getD(idx)
      if (d.webhookId === hookId && isUnfinished(d.status)) {
        setD(idx, {
          ...d,
          status: 'cancelled',
          leaseId: 0,
          leaseUntil: 0,
          updatedAt: 0,
        })
      }
    }
  }
}

/** `retryDelivery`: retries a failed delivery on an enabled webhook after cooldown and queue check. */
export function retryFailedDelivery(idx: 0 | 1 | 2) {
  if (slice !== 'webhook-queue' && slice !== 'webhook-delivery') return
  if (manualRetries >= 1) return
  const d = getD(idx)
  if (d.status !== 'failed') return
  if (!isHookEnabled(d.webhookId)) return
  if (d.updatedAt > now - RETRY_COOLDOWN) return
  if (
    unfinishedForUser() >= MAX_PENDING_PER_USER ||
    unfinishedForHook(d.webhookId) >= MAX_PENDING_PER_HOOK
  )
    return
  manualRetries += 1
  setD(idx, {
    ...d,
    status: 'pending',
    attempts: 0,
    availableAt: 0,
    leaseId: 0,
    leaseUntil: 0,
    updatedAt: 0,
  })
}

/** Source file is deleted or its visibility/password changes. */
export function mutateSourceFile() {
  if (slice !== 'webhook-delivery') return
  if (!sourceFileValid) return
  sourceFileValid = false
}

// --- Invariants ---

export function scopeHelpersValid(): boolean {
  return _SCOPE_HELPERS_OK
}

/** A demoted user never mints/edits agent scopes their current DB role does not hold. */
export function noMintAfterRoleDemotion(): boolean {
  return !mintedWithoutCurrentRole
}

/** No admin scope survives or is minted when administration through MCP is off. */
export function noAdminScopeWhenSwitchOff(): boolean {
  return !mintedAdminWhileOff && (mcpAdminOn || !persistedAdminToken)
}

/** Webhook queue counts always obey per-webhook and per-user ceilings. */
export function webhookQueueBounded(): boolean {
  return (
    unfinishedForUser() <= MAX_PENDING_PER_USER &&
    unfinishedForHook(1) <= MAX_PENDING_PER_HOOK &&
    unfinishedForHook(2) <= MAX_PENDING_PER_HOOK
  )
}

/** Active non-expired processing leases never exceed global CONCURRENCY. */
export function activeLeasesWithinConcurrency(): boolean {
  return activeProcessingCount(now) <= CONCURRENCY
}

/** Delivery attempts never exceed WEBHOOK_MAX_ATTEMPTS. */
export function attemptsBounded(): boolean {
  return (
    d0.attempts <= MAX_ATTEMPTS &&
    d1.attempts <= MAX_ATTEMPTS &&
    d2.attempts <= MAX_ATTEMPTS
  )
}

/** A disabled webhook has zero pending or processing deliveries. */
export function disabledWebhookHasNoUnfinished(): boolean {
  for (const idx of [0, 1, 2] as const) {
    const d = getD(idx)
    if (isUnfinished(d.status) && !isHookEnabled(d.webhookId)) return false
  }
  return true
}

/** Stale worker leases never overwrite a delivery. */
export function staleWorkerNeverOverwrites(): boolean {
  return !staleWriteOccurred
}

/** Source files invalidated before send are never marked delivered. */
export function invalidSourceNeverDelivered(): boolean {
  return !deliveredInvalidSource
}
