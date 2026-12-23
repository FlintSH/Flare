/**
 * Formal TLA-ts model of the commands of the integrations screen, sent by the
 * account's owner or by an agent for them:
 * - `lib/integrations/service.ts` (`runIntegrationCommand` with and without `within`, `createToken`, `updateToken`, `rotateToken`, `updateAgent`, `assertAgentScopes`, `forgetSecrets`)
 * - `lib/integrations/admin-scopes.ts` (`stripAdminScopes`)
 * - `lib/mcp/tools/integrations.ts` (`command`, `refuseBeyond`, `refuseFixed`)
 * - `lib/mcp/publish-check.ts` (`stillAllowed`, `credentialHolds`)
 * - `lib/mcp/transfer.ts` (`createSecretUrl`)
 *
 * A command reads who may send it before its transaction, and again inside it
 * with everything held that could take that away before the commit. An agent's
 * call also puts a new secret behind a one-time URL in that transaction, so
 * neither is saved without the other. The URL of the secret it replaces goes
 * there too.
 *
 * Exhaustive over one command at a time, which is what `lockIntegrationChanges`
 * allows an account, and everything that can happen between its steps.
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

type Command =
  | 'none'
  | 'create' // an agent makes a token: `create-token`, `connect-tool`
  | 'edit' // an agent changes the token it read: `update-token`
  | 'rotate' // an agent replaces its secret: `rotate-token`
  | 'grant' // the owner gives an administration scope: `create-token`, `update-agent`

type Step =
  | 'idle'
  | 'read' // knows the account's integrations and its own access, holds nothing
  | 'locked' // `runIntegrationCommand` has its locks
  | 'checked' // access was read again
  | 'ran' // `run()` has written, uncommitted
  | 'linked' // so has `createSecretUrl`

let command: Command = 'none'
let step: Step = 'idle'

/** What an administrator can change: the role, and two switches in Settings. */
let policy: 'allows' | 'demoted' | 'server-off' | 'administration-off' =
  'allows'
/**
 * `less` lacks a permission the token has or would get, `narrowed` the one the
 * tool itself needs. A named token bound to upload settings since is `fixed`:
 * it may make no token whose uploads are not.
 */
let connection: 'holds' | 'less' | 'narrowed' | 'fixed' | 'ended' = 'holds'
/** The token the agent edits: within the connection's own scopes, beyond them, or deleted. */
let token: 'within' | 'beyond' | 'gone' = 'within'
let adminToken = false
/** What the last command left: a new secret, and the URL that answers it. */
let secretSaved = false
let urlSaved = false
/** What URLs show of the token the agent edits: the secret it has, or one it had. */
let urlShows = { current: false, old: false }

let savedWithoutAccess = false
let changedBeyondConnection = false
let gaveMoreThanConnection = false

function byAgent(): boolean {
  return command !== 'grant'
}

function makesSecret(): boolean {
  return command === 'create' || command === 'rotate'
}

function changesToken(): boolean {
  return command === 'edit' || command === 'rotate'
}

function inTransaction(): boolean {
  return step !== 'idle' && step !== 'read'
}

/** `checksRoleAuthority`: a grant depends on the switches and the role. An edit of the owner's own token does not. */
function checksRoleAuthority(): boolean {
  return command === 'grant'
}

/** `lockRoleChangesShared`: settings and role changes wait. An agent's call passes `within`, and always takes it. */
function policyHeld(): boolean {
  return inTransaction() && (byAgent() || checksRoleAuthority())
}

/** `lockIntegrationChanges` */
function accountHeld(): boolean {
  return inTransaction()
}

/** `holdConnection`: `FOR SHARE` from the check to the commit. */
function connectionHeld(): boolean {
  return byAgent() && inTransaction() && step !== 'locked'
}

/** What the command stands on, as the database has it now. */
function hasAccess(): boolean {
  if (policy === 'demoted' || policy === 'server-off') return false
  if (!byAgent()) return policy === 'allows'
  return connection === 'holds' || connection === 'less'
}

function rollBack() {
  command = 'none'
  step = 'idle'
}

/** Every URL that shows a secret of the token goes. */
function forgetSecrets() {
  urlShows = { current: false, old: false }
}

/** The token has another secret, or none: what a URL shows is an old one from here on. */
function replaceSecret() {
  urlShows = { current: false, old: urlShows.current || urlShows.old }
  forgetSecrets()
}

/**
 * The first look, with nothing held: the session's permissions, or the
 * agent's. `save_api_token` also refuses a token that can do more than the
 * connection (`refuseBeyond`).
 */
export function send(next: 'create' | 'edit' | 'rotate' | 'grant') {
  if (step !== 'idle' || policy === 'demoted' || policy === 'server-off') return
  if (next !== 'grant' && connection !== 'holds') return
  if ((next === 'edit' || next === 'rotate') && token !== 'within') return
  command = next
  step = 'read'
  secretSaved = false
  urlSaved = false
}

/** Settings and role lock, the account's row, then `lockIntegrationChanges`. */
export function takeLocks() {
  if (step === 'read') step = 'locked'
}

/** `stillAllowed` and `refuseFixed` for an agent, `assertAgentScopes` for a grant. */
export function checkAgain() {
  if (step !== 'locked') return
  if (!hasAccess()) return rollBack()
  step = 'checked'
}

/**
 * `run()` finds the token gone, or changes it as it is now. With more than the
 * connection had when it called, `refuseBeyond` undoes that; with more than it
 * has now, `stillAllowed` does, asked again for what the token holds.
 */
export function run() {
  if (step !== 'checked') return
  if (changesToken() && token !== 'within') return rollBack()
  if (byAgent() && connection === 'less') return rollBack()
  step = 'ran'
}

/** `createSecretUrl` on the same transaction. At its limit, `TransferLimitError` undoes the command as well. */
export function linkSecret(room: boolean) {
  if (step !== 'ran' || !makesSecret()) return
  if (!room) return rollBack()
  step = 'linked'
}

export function commit() {
  if (step !== 'linked' && (step !== 'ran' || makesSecret())) return
  if (!hasAccess()) savedWithoutAccess = true
  if (command === 'grant') adminToken = true
  if (changesToken() && token !== 'within') changedBeyondConnection = true
  if (byAgent() && connection !== 'holds') gaveMoreThanConnection = true
  secretSaved = makesSecret()
  urlSaved = step === 'linked'
  if (command === 'rotate') {
    replaceSecret()
    urlShows = { ...urlShows, current: urlSaved }
  }
  command = 'none'
  step = 'idle'
}

/** `revokeConnection`: a disconnect, its client, a replayed refresh token. It waits for the connection's row alone. */
export function endConnection() {
  if (connection === 'ended' || connectionHeld()) return
  connection = 'ended'
}

/** `updateAgent` takes a permission away, one the token has or the one the tool needs, or `updateToken` binds the agent's own token. */
export function narrowConnection(to: 'less' | 'narrowed' | 'fixed') {
  if (connection !== 'holds' && connection !== 'less') return
  if (connection === to || accountHeld() || connectionHeld()) return
  connection = to
}

/** The owner gives the token more than the agent has, or deletes it. */
export function ownerChangesToken(to: 'beyond' | 'gone') {
  if (token === 'gone' || token === to || accountHeld()) return
  token = to
  if (to === 'gone') replaceSecret()
}

/** The owner replaces its secret, and reads the new one on the screen. */
export function ownerReplacesSecret() {
  if (token === 'gone' || accountHeld()) return
  replaceSecret()
}

/** Somebody fetches the secret, or its URL expires. */
export function endSecretUrl() {
  urlShows = { ...urlShows, current: false }
}

/** `lockRoleChanges` or `lockSettings`. Turning administration off also runs `stripAdminScopes`. */
export function administratorChanges(
  to: 'demoted' | 'server-off' | 'administration-off'
) {
  if (policy !== 'allows' || policyHeld()) return
  policy = to
  if (to === 'administration-off') adminToken = false
}

// --- Invariants ---

export function scopeHelpersValid(): boolean {
  return _SCOPE_HELPERS_OK
}

/**
 * Nothing is saved once what the command stands on is gone: the connection,
 * its permission, the role's or the server.
 */
export function savesOnlyWithAccess(): boolean {
  return !savedWithoutAccess
}

/** No admin scope survives or is minted when administration through MCP is off. */
export function noAdminScopeWhenSwitchOff(): boolean {
  return policy !== 'administration-off' || !adminToken
}

/** An agent's new secret and the one URL that answers it are saved together, or neither is. */
export function everySecretHasItsUrl(): boolean {
  return secretSaved === urlSaved
}

/** No URL shows a secret the token no longer has. */
export function noUrlShowsAnOldSecret(): boolean {
  return !urlShows.old
}

/** A token its owner widened during the call is not the agent's to change, nor its new secret to hand out. */
export function changesOnlyTokensWithinTheConnection(): boolean {
  return !changedBeyondConnection
}

/** A token gets nothing the connection lost while the call was running. */
export function givesOnlyWhatTheConnectionHolds(): boolean {
  return !gaveMoreThanConnection
}
