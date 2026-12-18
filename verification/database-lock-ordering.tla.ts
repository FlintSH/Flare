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
 *
 * Covers the fixed canonical lock chains across the codebase, including
 * `lib/integrations/service.ts` (`locksUserRow` acquires `User FOR UPDATE`
 * before `IntegrationChanges` for every command that inserts into `ApiToken`
 * or `Webhook` or updates token upload settings, eliminating the AB-BA
 * deadlock with PostgreSQL's implicit FK `FOR KEY SHARE` lock on `User`).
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
  | 'File'
  | 'EmailToken'
  | 'MailOutbox'
  | 'Invite'

type LockReq = { lock: LockId; mode: LockMode }

type TxKind =
  | 'chunkedUpload'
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
  | 'integrationWithUser'
  | 'integrationWebhookOrAgent'

const CHAINS: Record<TxKind, LockReq[]> = {
  // lib/uploads/chunks.ts + lib/uploads/finalize.ts
  chunkedUpload: [
    { lock: 'UploadSession', mode: 'X' },
    { lock: 'Settings', mode: 'S' },
    { lock: 'RoleChanges', mode: 'S' },
    { lock: 'User', mode: 'X' },
    { lock: 'ApiToken', mode: 'S' },
    { lock: 'AgentConn', mode: 'S' },
    { lock: 'File', mode: 'X' },
    { lock: 'WebhookQueue', mode: 'X' },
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
    { lock: 'File', mode: 'X' },
    { lock: 'MailBudget', mode: 'X' },
    { lock: 'MailOutbox', mode: 'X' },
  ],
  // lib/users/delete-account.ts + lib/storage/deletion.ts
  deleteAccount: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'RoleChanges', mode: 'X' },
    { lock: 'User', mode: 'X' },
    { lock: 'DataExport', mode: 'X' },
    { lock: 'File', mode: 'X' },
    { lock: 'Invite', mode: 'X' },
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
  // lib/oauth/authorize.ts + lib/oauth/tokens.ts
  oauthRedeem: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'User', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
  ],
  // lib/auth/security/required-passkeys.ts + lib/auth/security/passkeys.ts
  securityPasskey: [
    { lock: 'Settings', mode: 'S' },
    { lock: 'User', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
  ],
  // lib/files/manage.ts + lib/files/expiry.ts + lib/folders/service.ts + lib/tags/manage.ts
  fileManage: [
    { lock: 'User', mode: 'X' },
    { lock: 'File', mode: 'X' },
  ],
  // lib/search/visual/indexer.ts (queueExistingFiles, dropSwitchedOff)
  visualIndexer: [
    { lock: 'Settings', mode: 'X' },
    { lock: 'File', mode: 'X' },
  ],
  // lib/integrations/service.ts (canonical User -> IntegrationChanges -> ApiToken)
  integrationWithUser: [
    { lock: 'Settings', mode: 'S' },
    { lock: 'RoleChanges', mode: 'S' },
    { lock: 'User', mode: 'X' },
    { lock: 'IntegrationChanges', mode: 'X' },
    { lock: 'ApiToken', mode: 'X' },
  ],
  // lib/integrations/service.ts (webhook toggle/delete/test/retry, update/disconnect agent)
  integrationWebhookOrAgent: [
    { lock: 'Settings', mode: 'S' },
    { lock: 'RoleChanges', mode: 'S' },
    { lock: 'IntegrationChanges', mode: 'X' },
    { lock: 'AgentConn', mode: 'X' },
    { lock: 'WebhookQueue', mode: 'X' },
  ],
}

type TxState = { kind: TxKind; step: number } | null

let t1: TxState = null
let t2: TxState = null

function conflicts(a: LockMode, b: LockMode): boolean {
  return a === 'X' || b === 'X'
}

function heldConflict(other: TxState, req: LockReq): boolean {
  if (other === null) return false
  const chain = CHAINS[other.kind]
  for (let i = 0; i < other.step; i++) {
    if (chain[i].lock === req.lock && conflicts(chain[i].mode, req.mode)) {
      return true
    }
  }
  return false
}

export const beginT1 = (kind: TxKind) => {
  if (t1 !== null) return
  t1 = { kind, step: 0 }
}

export const beginT2 = (kind: TxKind) => {
  if (t2 !== null) return
  t2 = { kind, step: 0 }
}

export const stepT1 = () => {
  if (t1 === null) return
  const chain = CHAINS[t1.kind]
  if (t1.step === chain.length) {
    t1 = null
    return
  }
  const nextReq = chain[t1.step]
  if (heldConflict(t2, nextReq)) return
  t1 = { kind: t1.kind, step: t1.step + 1 }
}

export const stepT2 = () => {
  if (t2 === null) return
  const chain = CHAINS[t2.kind]
  if (t2.step === chain.length) {
    t2 = null
    return
  }
  const nextReq = chain[t2.step]
  if (heldConflict(t1, nextReq)) return
  t2 = { kind: t2.kind, step: t2.step + 1 }
}

/** Safety: no two transactions ever hold conflicting lock modes on the same lock. */
export const lockMutualExclusion = () => {
  if (t1 === null || t2 === null) return true
  const c1 = CHAINS[t1.kind]
  const c2 = CHAINS[t2.kind]
  for (let i = 0; i < t1.step; i++) {
    for (let j = 0; j < t2.step; j++) {
      if (c1[i].lock === c2[j].lock && conflicts(c1[i].mode, c2[j].mode)) {
        return false
      }
    }
  }
  return true
}

/** Safety: no circular wait (AB-BA deadlock) can ever arise. */
export const noCircularWait = () => {
  if (t1 === null || t2 === null) return true
  const c1 = CHAINS[t1.kind]
  const c2 = CHAINS[t2.kind]
  if (t1.step >= c1.length || t2.step >= c2.length) return true
  const t1Blocked = heldConflict(t2, c1[t1.step])
  const t2Blocked = heldConflict(t1, c2[t2.step])
  return !(t1Blocked && t2Blocked)
}
