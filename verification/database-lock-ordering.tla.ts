/**
 * Formal PostgreSQL lock-ordering model for Flare (`lib/database/locks.ts` +
 * every multi-lock transaction across `lib/` and `app/`).
 *
 * Models PostgreSQL shared (`S`) vs exclusive (`X`) lock compatibility across
 * two concurrent transactions choosing any pair from Flare's distinct
 * multi-lock transaction chains, and proves:
 * - Mutual exclusion (`lockMutualExclusion`): conflicting modes are never
 *   held concurrently on the same advisory lock or table row.
 * - Deadlock / circular-wait freedom (`noCircularWait` + TLC `-checkDeadlock`):
 *   every lock chain following `lib/database/locks.ts` is cycle-free.
 * - One order (`chainsFollowOneOrder`), which holds for more than two at once:
 *   upload session, settings, roles, the account, its integration changes, a
 *   token or a connection, a transfer URL. Deleting an account is the
 *   exception. PostgreSQL cascades to its rows in an order of its own, so
 *   whoever reaches a transfer URL without the account's row passes over one
 *   that is held (`SKIP LOCKED`).
 *
 * One lock stands for all rows of a table. For `File` that is fair because a
 * transaction that changes several takes them in the order of their IDs
 * (`lockFileRows`).
 *
 * Covers the fixed canonical lock chains across the codebase, including
 * `lib/integrations/service.ts` (`locksUserRow` acquires `User FOR UPDATE`
 * before `IntegrationChanges` for every command that inserts into `ApiToken`
 * or `Webhook`, updates token upload settings or waits for the transfer URLs
 * of a token, eliminating the AB-BA deadlock with PostgreSQL's implicit FK
 * `FOR KEY SHARE` lock on `User`), and the saves of an agent, which take its
 * token's or connection's row `FOR SHARE` on top (`stillAllowed` in
 * `lib/mcp/publish-check.ts`).
 */

type LockMode = 'S' | 'X'
type LockId =
  | 'UploadSession'
  | 'Settings'
  | 'RoleChanges'
  | 'User'
  | 'EmailAddress'
  | 'IntegrationChanges'
  | 'WebhookQueue'
  | 'MailClaims'
  | 'MailBudget'
  | 'DataExport'
  | 'ApiToken'
  | 'AgentConn'
  | 'Webhook'
  | 'AgentTransfer'
  | 'File'
  | 'EmailToken'
  | 'MailOutbox'
  | 'Invite'

/** `skip` is `SKIP LOCKED`: never waits, and goes without a row somebody else holds. */
type LockReq = { lock: LockId; mode: LockMode; skip?: true }

type TxKind =
  | 'chunkedUpload'
  | 'uploadStart'
  | 'archivePublish'
  | 'sharedArchiveRecheck'
  | 'emailConfirm'
  | 'emailRequestChange'
  | 'emailCancel'
  | 'emailConfigSave'
  | 'adminUserUpdate'
  | 'deleteAccount'
  | 'dataExportMutation'
  | 'mailTestDeliver'
  | 'oauthRedeem'
  | 'securityPasskey'
  | 'fileManage'
  | 'visualIndexer'
  | 'settingsSave'
  | 'integrationWithUser'
  | 'integrationWebhook'
  | 'integrationUpdateAgent'
  | 'tokenRotate'
  | 'tokenEnd'
  | 'connectionEnd'
  | 'createTransfer'
  | 'agentToken'
  | 'agentWebhook'
  | 'agentProfile'
  | 'agentAppearance'
  | 'agentIndexing'
  | 'agentPause'
  | 'agentMailRetry'

const CHAINS: Record<TxKind, LockReq[]> = {
  // lib/uploads/chunks.ts + lib/uploads/finalize.ts + lib/mcp/upload-url.ts (publishing)
  chunkedUpload: [
    { lock: 'UploadSession', mode: 'X' },
    { lock: 'Settings', mode: 'S' },
    { lock: 'RoleChanges', mode: 'S' },
    { lock: 'User', mode: 'X' },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
    { lock: 'AgentTransfer', mode: 'X' },
    { lock: 'File', mode: 'X' },
    { lock: 'WebhookQueue', mode: 'X' },
    { lock: 'Webhook', mode: 'S' },
  ],
  // lib/mcp/upload-url.ts (nextStep) + lib/mcp/transfer.ts (startUpload)
  uploadStart: [
    { lock: 'UploadSession', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X' },
  ],
  // lib/archives/service.ts (lockPublication)
  archivePublish: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'RoleChanges', mode: 'X' },
    { lock: 'User', mode: 'X' },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
    { lock: 'File', mode: 'X' },
    { lock: 'WebhookQueue', mode: 'X' },
    { lock: 'Webhook', mode: 'S' },
  ],
  // lib/archives/sharing.ts (recheckSharedArchive)
  sharedArchiveRecheck: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'RoleChanges', mode: 'X' },
    { lock: 'File', mode: 'S' },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
  ],
  // lib/email/account.ts (confirmEmailToken, resetPassword) + lib/email/tokens.ts
  emailConfirm: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'User', mode: 'X' },
    { lock: 'EmailToken', mode: 'X' },
    { lock: 'EmailAddress', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X' },
    { lock: 'MailBudget', mode: 'X' },
    { lock: 'MailOutbox', mode: 'X' },
  ],
  // lib/email/account.ts (requestEmailChange, enrollEmail, resendVerification, requestPasswordReset)
  emailRequestChange: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'User', mode: 'X' },
    { lock: 'EmailAddress', mode: 'X' },
    { lock: 'EmailToken', mode: 'X' },
    { lock: 'MailBudget', mode: 'X' },
    { lock: 'MailOutbox', mode: 'X' },
  ],
  // lib/email/account.ts (cancelEmailChange)
  emailCancel: [
    { lock: 'User', mode: 'X' },
    { lock: 'EmailToken', mode: 'X' },
  ],
  // lib/email/config.ts (saveEmailConfig)
  emailConfigSave: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'RoleChanges', mode: 'X' },
    { lock: 'MailOutbox', mode: 'X' },
  ],
  // lib/users/admin.ts, lib/email/user-actions.ts, app/api/auth/register/route.ts, app/api/setup/route.ts
  adminUserUpdate: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'RoleChanges', mode: 'X' },
    { lock: 'Invite', mode: 'X' },
    { lock: 'User', mode: 'X' },
    { lock: 'EmailAddress', mode: 'X' },
    { lock: 'EmailToken', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X' },
    { lock: 'File', mode: 'X' },
    { lock: 'MailBudget', mode: 'X' },
    { lock: 'MailOutbox', mode: 'X' },
  ],
  // lib/users/delete-account.ts + lib/storage/deletion.ts, then the cascade,
  // here in the order that crosses everyone else's
  deleteAccount: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'RoleChanges', mode: 'X' },
    { lock: 'User', mode: 'X' },
    { lock: 'DataExport', mode: 'X' },
    { lock: 'File', mode: 'X' },
    { lock: 'Invite', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
    { lock: 'ApiToken', mode: 'X' },
    { lock: 'Webhook', mode: 'X' },
  ],
  // lib/users/export-jobs.ts (startExport, discardExport, expireExports)
  dataExportMutation: [
    { lock: 'User', mode: 'X' },
    { lock: 'DataExport', mode: 'X' },
  ],
  // lib/email/outbox.ts (deliverTestEmail, claimMail)
  mailTestDeliver: [
    { lock: 'MailClaims', mode: 'X' },
    { lock: 'MailBudget', mode: 'X' },
    { lock: 'MailOutbox', mode: 'X' },
  ],
  // lib/oauth/authorize.ts + lib/oauth/tokens.ts (a code used twice ends its connection)
  oauthRedeem: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'User', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X', skip: true },
  ],
  // lib/auth/security/required-passkeys.ts + lib/auth/security/passkeys.ts
  securityPasskey: [
    { lock: 'Settings', mode: 'S' },
    { lock: 'User', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X' },
  ],
  // lib/files/manage.ts + lib/files/expiry.ts + lib/folders/service.ts + lib/tags/manage.ts
  fileManage: [
    { lock: 'User', mode: 'X' },
    { lock: 'File', mode: 'X' },
  ],
  // lib/search/visual/indexer.ts (queueExistingFiles, dropSwitchedOff, release)
  visualIndexer: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'File', mode: 'X' },
  ],
  // lib/config/patch.ts + lib/integrations/admin-scopes.ts (stripAdminScopes)
  settingsSave: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'RoleChanges', mode: 'X' },
    { lock: 'ApiToken', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X', skip: true },
  ],
  // lib/integrations/service.ts (canonical User -> IntegrationChanges -> ApiToken)
  integrationWithUser: [
    { lock: 'Settings', mode: 'S' },
    { lock: 'RoleChanges', mode: 'S' },
    { lock: 'User', mode: 'X' },
    { lock: 'IntegrationChanges', mode: 'X' },
    { lock: 'ApiToken', mode: 'X' },
  ],
  // lib/integrations/service.ts (webhook toggle/delete/test/retry, a new
  // signing secret), and the URL that would still show the one before
  integrationWebhook: [
    { lock: 'IntegrationChanges', mode: 'X' },
    { lock: 'WebhookQueue', mode: 'X' },
    { lock: 'Webhook', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X', skip: true },
  ],
  // lib/integrations/service.ts (updateAgent)
  integrationUpdateAgent: [
    { lock: 'Settings', mode: 'S' },
    { lock: 'RoleChanges', mode: 'S' },
    { lock: 'IntegrationChanges', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
  ],
  // lib/integrations/service.ts (rotateToken): the token lives on, so its
  // transfer URLs are waited for, with the account's row held
  tokenRotate: [
    { lock: 'User', mode: 'X' },
    { lock: 'IntegrationChanges', mode: 'X' },
    { lock: 'ApiToken', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X' },
  ],
  // lib/integrations/service.ts (deleteToken, revokeToken)
  tokenEnd: [
    { lock: 'IntegrationChanges', mode: 'X' },
    { lock: 'ApiToken', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X', skip: true },
  ],
  // lib/oauth/connections.ts (revokeConnection), from the screen, by the client or for a replay
  connectionEnd: [
    { lock: 'IntegrationChanges', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X', skip: true },
  ],
  // lib/mcp/transfer.ts (createTransfer with `stillSignedIn`)
  createTransfer: [
    { lock: 'User', mode: 'X' },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
    { lock: 'AgentTransfer', mode: 'X' },
  ],
  // lib/mcp/tools/integrations.ts (command: runIntegrationCommand with `within`),
  // for a token or a connection it changes, and a new secret's URL
  agentToken: [
    { lock: 'Settings', mode: 'S' },
    { lock: 'RoleChanges', mode: 'S' },
    { lock: 'User', mode: 'X' },
    { lock: 'IntegrationChanges', mode: 'X' },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
    { lock: 'ApiToken', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X', skip: true },
    { lock: 'AgentTransfer', mode: 'X' },
  ],
  // The same for a webhook. Here the URL comes after the queue, and in an
  // upload before it: both hold the account's row.
  agentWebhook: [
    { lock: 'Settings', mode: 'S' },
    { lock: 'RoleChanges', mode: 'S' },
    { lock: 'User', mode: 'X' },
    { lock: 'IntegrationChanges', mode: 'X' },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
    { lock: 'WebhookQueue', mode: 'X' },
    { lock: 'Webhook', mode: 'X' },
    { lock: 'AgentTransfer', mode: 'X', skip: true },
    { lock: 'AgentTransfer', mode: 'X' },
  ],
  // lib/users/avatar.ts, lib/users/profile.ts, lib/users/preferences.ts and
  // lib/uploads/profiles.ts with a check + lib/mcp/tools/own-image.ts
  agentProfile: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'RoleChanges', mode: 'X' },
    { lock: 'User', mode: 'X' },
    { lock: 'File', mode: 'S', skip: true },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
  ],
  // lib/customization/store.ts, lib/customization/favicon/server.ts with a check
  agentAppearance: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'File', mode: 'S', skip: true },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
  ],
  // lib/search/manage-index.ts (indexExistingFiles) with a check
  agentIndexing: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
    { lock: 'File', mode: 'X' },
  ],
  // lib/search/manage-index.ts (pauseIndexing) with a check
  agentPause: [
    { lock: 'Settings', mode: 'S' },
    { lock: 'RoleChanges', mode: 'S' },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
    { lock: 'File', mode: 'X' },
  ],
  // lib/email/outbox.ts (retryMails) with a check
  agentMailRetry: [
    { lock: 'Settings', mode: 'S' },
    { lock: 'RoleChanges', mode: 'S' },
    { lock: 'User', mode: 'X' },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
    { lock: 'MailOutbox', mode: 'X' },
  ],
}

const KINDS = Object.keys(CHAINS) as TxKind[]

/** What `lib/database/locks.ts` and `lib/oauth/connections.ts` put in order. An agent has a token or a connection, never both. */
const RANK: Partial<Record<LockId, number>> = {
  UploadSession: 0,
  Settings: 1,
  RoleChanges: 2,
  User: 3,
  IntegrationChanges: 4,
  ApiToken: 5,
  AgentConn: 5,
  AgentTransfer: 6,
}

const _ONE_ORDER = KINDS.every((kind) => {
  if (kind === 'deleteAccount') return true
  const ranks = CHAINS[kind].flatMap(({ lock }) => RANK[lock] ?? [])
  return ranks.every((rank, i) => i === 0 || ranks[i - 1] <= rank)
})

/** `step` requests are behind it; `passed` says one of them went without its row. */
type TxState = { kind: TxKind; step: number; passed: boolean } | null

let t1: TxState = null
let t2: TxState = null
let picked: number[] = []

function conflicts(a: LockMode, b: LockMode): boolean {
  return a === 'X' || b === 'X'
}

/** Whether the transaction holds what it asked for in one of its steps. */
function holds(tx: TxState, i: number): boolean {
  if (tx === null || i >= tx.step) return false
  return !(tx.passed && CHAINS[tx.kind][i].skip)
}

function heldConflict(other: TxState, req: LockReq): boolean {
  if (other === null) return false
  return CHAINS[other.kind].some(
    ({ lock, mode }, i) =>
      lock === req.lock && conflicts(mode, req.mode) && holds(other, i)
  )
}

/**
 * Picks a pair of chains by two base-6 digits each. An action for every kind
 * would have each state try some sixty actions, where these are eight.
 */
export function pick(digit: 0 | 1 | 2 | 3 | 4 | 5) {
  if (t1 !== null) return
  if (picked.length < 3) {
    picked = [...picked, digit]
    return
  }
  const a = (picked[0] * 6 + picked[1]) % KINDS.length
  const b = (picked[2] * 6 + digit) % KINDS.length
  picked = []
  t1 = { kind: KINDS[Math.min(a, b)], step: 0, passed: false }
  t2 = { kind: KINDS[Math.max(a, b)], step: 0, passed: false }
}

/** Whether the other transaction has to end before this one goes on. */
function waits(tx: NonNullable<TxState>, other: TxState): boolean {
  const req = CHAINS[tx.kind][tx.step]
  return !req.skip && heldConflict(other, req)
}

/** The next request is granted, or passes over a row the other holds. */
function advance(tx: NonNullable<TxState>, other: TxState): TxState {
  const passed = heldConflict(other, CHAINS[tx.kind][tx.step])
  return { kind: tx.kind, step: tx.step + 1, passed: tx.passed || passed }
}

/** Once one of the two commits, nothing can stop the other. */
function done(tx: NonNullable<TxState>): boolean {
  if (tx.step < CHAINS[tx.kind].length) return false
  t1 = null
  t2 = null
  return true
}

export function stepT1() {
  if (t1 === null || done(t1) || waits(t1, t2)) return
  t1 = advance(t1, t2)
}

export function stepT2() {
  if (t2 === null || done(t2) || waits(t2, t1)) return
  t2 = advance(t2, t1)
}

// --- Invariants ---

/** Safety: no two transactions ever hold conflicting lock modes on the same lock. */
export function lockMutualExclusion(): boolean {
  if (t1 === null || t2 === null) return true
  const [one, two] = [t1, t2]
  return CHAINS[one.kind].every(
    (a, i) =>
      !holds(one, i) ||
      CHAINS[two.kind].every(
        (b, j) =>
          !holds(two, j) || a.lock !== b.lock || !conflicts(a.mode, b.mode)
      )
  )
}

/** Safety: no circular wait (AB-BA deadlock) can ever arise. */
export function noCircularWait(): boolean {
  if (t1 === null || t2 === null) return true
  if (!CHAINS[t1.kind][t1.step] || !CHAINS[t2.kind][t2.step]) return true
  return !(waits(t1, t2) && waits(t2, t1))
}

/** Every chain but the cascade takes these locks in one order, so no ring of transactions can wait for each other. */
export function chainsFollowOneOrder(): boolean {
  return _ONE_ORDER
}
