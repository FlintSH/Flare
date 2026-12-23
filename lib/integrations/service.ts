import { Prisma } from '@prisma/client'
import { z } from 'zod'

import { readConfig } from '@/lib/config'
import {
  lockIntegrationChanges,
  lockRoleChangesShared,
  lockUserRow,
  lockWebhookQueue,
} from '@/lib/database/locks'
import { prisma } from '@/lib/database/prisma'
import { HttpError } from '@/lib/http/errors'
import { scopeAvailable } from '@/lib/mcp/catalog'
import { administrationOn, mcpEnabled } from '@/lib/mcp/settings'
import {
  listConnections,
  lockConnection,
  pastGrant,
  revokeConnection,
} from '@/lib/oauth/connections'
import {
  ADMIN_TOKEN_EXPIRY_LEEWAY_SECONDS,
  ADMIN_TOKEN_MAX_DAYS,
} from '@/lib/oauth/constants'
import { SIGN_IN_SCOPES, signInScopes } from '@/lib/oauth/urls'
import {
  type Permission,
  type PermissionSubject,
  hasPermission,
} from '@/lib/permissions/catalog'
import { getUserAccess } from '@/lib/permissions/server'
import { publicOrigin } from '@/lib/security/public-origin'
import { encryptSecret } from '@/lib/security/secret-box'
import { findOwnedProfile, withOwnedReferences } from '@/lib/uploads/profiles'
import {
  type UploadProfileOptions,
  savedUploadOptionsSchema,
  uploadProfileOptionsSchema,
} from '@/lib/uploads/schema'
import {
  UPLOADER_CLIENT_IDS,
  type UploaderClientId,
} from '@/lib/uploads/uploader-clients'
import {
  type UploaderFile,
  uploaderFile,
  uploaderToolOptions,
} from '@/lib/uploads/uploader-clients/server'

import {
  API_SCOPES,
  API_SCOPE_CATALOG,
  type ApiScope,
  MCP_SCOPE,
  holdsAdminScope,
  isAdminScope,
  scopeWorksOverApi,
} from './bearer-routes'
import { CONNECTION_NAME_MAX_LENGTH, WEBHOOK_URL_MAX_LENGTH } from './limits'
import { resolveWebhookTarget } from './security'
import { createRandomApiToken, createWebhookSecret } from './tokens'
import {
  TEST_EVENT_PREFIX,
  WEBHOOK_SECRET_PURPOSE,
  testEventPayload,
  webhooksWithQueueRoom,
} from './webhooks'

const MAX_ACTIVE_TOKENS = 50
const MAX_WEBHOOKS = 10
const TESTS_PER_HOUR = 10

/** A command the account's integrations refuse. Like every command result, it is never cached. */
export class IntegrationError extends HttpError {
  constructor(message: string) {
    super(400, message, { headers: { 'cache-control': 'no-store' } })
    this.name = 'IntegrationError'
  }
}

const name = z.string().trim().min(1).max(CONNECTION_NAME_MAX_LENGTH)
const id = z.string().min(1)
const scopes = z.array(z.enum(API_SCOPES)).min(1).max(API_SCOPES.length)
const profileId = z.string().min(1).nullable().optional()
/** Upload settings of the token's own, in the shape a profile saves; null clears them. */
const uploadOptions = savedUploadOptionsSchema.nullable().optional()
const expiresAt = z.string().datetime().nullable().optional()
const webhookUrl = z.string().max(WEBHOOK_URL_MAX_LENGTH)
/** A screenshot tool's own switches; the tool's schema reads them. */
const toolOptions = z.record(z.string(), z.unknown()).optional()

const createTokenCommand = z.strictObject({
  action: z.literal('create-token'),
  name,
  scopes,
  profileId,
  uploadOptions,
  expiresAt,
})
const updateTokenCommand = z.strictObject({
  action: z.literal('update-token'),
  id,
  name: name.optional(),
  scopes: scopes.optional(),
  profileId,
  uploadOptions,
  expiresAt,
})
const rotateTokenCommand = z.strictObject({
  action: z.literal('rotate-token'),
  id,
  toolOptions,
})
const connectToolCommand = z.strictObject({
  action: z.literal('connect-tool'),
  tool: z.enum(
    UPLOADER_CLIENT_IDS as [UploaderClientId, ...UploaderClientId[]]
  ),
  name,
  toolOptions,
  profileId,
  uploadOptions,
})
const createWebhookCommand = z.strictObject({
  action: z.literal('create-webhook'),
  name,
  url: webhookUrl,
})
const updateWebhookCommand = z.strictObject({
  action: z.literal('update-webhook'),
  id,
  name: name.optional(),
  url: webhookUrl.optional(),
})
const updateAgentCommand = z.strictObject({
  action: z.literal('update-agent'),
  id,
  scopes,
})
const integrationCommand = z.discriminatedUnion('action', [
  createTokenCommand,
  updateTokenCommand,
  z.strictObject({ action: z.literal('revoke-token'), id }),
  z.strictObject({ action: z.literal('delete-token'), id }),
  rotateTokenCommand,
  connectToolCommand,
  createWebhookCommand,
  updateWebhookCommand,
  z.strictObject({ action: z.literal('rotate-webhook-secret'), id }),
  z.strictObject({
    action: z.literal('toggle-webhook'),
    id,
    enabled: z.boolean(),
  }),
  z.strictObject({ action: z.literal('delete-webhook'), id }),
  z.strictObject({ action: z.literal('test-webhook'), id }),
  z.strictObject({ action: z.literal('retry-delivery'), id }),
  z.strictObject({ action: z.literal('disconnect-agent'), id }),
  updateAgentCommand,
])

const commandPermission = {
  'create-token': 'tokens.manage',
  'update-token': 'tokens.manage',
  'revoke-token': 'tokens.manage',
  'delete-token': 'tokens.manage',
  'rotate-token': 'tokens.manage',
  // A tool's file carries a credential, as the older downloads do.
  'connect-tool': 'tokens.manage',
  'create-webhook': 'webhooks.manage',
  'update-webhook': 'webhooks.manage',
  'rotate-webhook-secret': 'webhooks.manage',
  'toggle-webhook': 'webhooks.manage',
  'delete-webhook': 'webhooks.manage',
  'test-webhook': 'webhooks.manage',
  'retry-delivery': 'webhooks.manage',
  // An agent that signed in is managed by whoever may create a token.
  'disconnect-agent': 'tokens.manage',
  'update-agent': 'tokens.manage',
} satisfies Record<z.infer<typeof integrationCommand>['action'], Permission>

const tokenSelect = {
  id: true,
  name: true,
  scopes: true,
  profileId: true,
  uploadOptions: true,
  tool: true,
  expiresAt: true,
  revokedAt: true,
  lastUsedAt: true,
  createdAt: true,
} as const
const webhookSelect = {
  id: true,
  name: true,
  url: true,
  enabled: true,
  createdAt: true,
} as const

type Account = { id: string } & PermissionSubject
type Transaction = Prisma.TransactionClient

type StoredToken = Prisma.ApiTokenGetPayload<{ select: typeof tokenSelect }>

/**
 * A token as the screen lists it: never its secret or digest. Its own upload
 * settings are read as uploads read them; a stored value this version cannot
 * read shows as settings with nothing chosen, which still fix its uploads.
 */
function tokenRow(token: StoredToken) {
  if (token.uploadOptions === null || token.uploadOptions === undefined)
    return token
  const settings = uploadProfileOptionsSchema.safeParse(token.uploadOptions)
  const read: UploadProfileOptions = settings.success ? settings.data : {}
  return { ...token, uploadOptions: read }
}

/**
 * Whether agents can connect, the address they connect to (the public
 * address, or null for the browser's own when none is configured) and
 * whether administration through MCP is on, so the screen offers its scopes.
 * While the MCP server is off the screen shows nothing about agents, so no
 * address and no administration.
 */
async function agentAccess() {
  const enabled = await mcpEnabled()
  const origin = enabled ? publicOrigin() : null
  return {
    enabled,
    url: origin ? `${origin.href.replace(/\/+$/, '')}/api/mcp` : null,
    administration: enabled && (await administrationOn()),
  }
}

/** The integrations screen. An account sees each list only while it may manage it. */
export async function listIntegrations(account: Account) {
  const userId = account.id
  const managesTokens = hasPermission(account, 'tokens.manage')
  const managesWebhooks = hasPermission(account, 'webhooks.manage')
  const [tokens, webhooks, deliveries, profiles, agents] = await Promise.all([
    prisma.apiToken.findMany({
      where: { userId },
      select: tokenSelect,
      orderBy: { createdAt: 'desc' },
      take: 100,
    }),
    prisma.webhook.findMany({
      where: { userId },
      select: webhookSelect,
      orderBy: { createdAt: 'desc' },
    }),
    prisma.webhookDelivery.findMany({
      where: { webhook: { userId } },
      select: {
        id: true,
        eventId: true,
        webhookId: true,
        status: true,
        attempts: true,
        availableAt: true,
        lastError: true,
        deliveredAt: true,
        createdAt: true,
      },
      orderBy: { createdAt: 'desc' },
      take: 50,
    }),
    prisma.uploadProfile.findMany({
      where: { userId },
      select: { id: true, name: true },
      orderBy: { name: 'asc' },
    }),
    // Agents connect with tokens or sign in, and both are managed with the
    // same permission, so only an account that holds it is told about them.
    managesTokens ? agentScreen(userId) : undefined,
  ])
  return {
    tokens: managesTokens ? tokens.map(tokenRow) : [],
    webhooks: managesWebhooks ? webhooks : [],
    deliveries: managesWebhooks ? deliveries : [],
    profiles: managesTokens ? profiles : [],
    ...agents,
  }
}

/**
 * What the screen shows about agents: whether they can connect and where,
 * and the agents that signed in to this account. While the MCP server is off
 * no connection works, and none is listed.
 */
async function agentScreen(userId: string) {
  const mcp = await agentAccess()
  return {
    mcp,
    connections: mcp.enabled ? await listConnections(userId) : [],
  }
}

const invalidCommand = () =>
  new HttpError(400, 'Check the integration settings and try again.')

type Command = z.infer<typeof integrationCommand>

/**
 * Whether a command must lock the account's `"User"` row before taking
 * `lockIntegrationChanges`:
 * - `create-token`, `connect-tool`, and `create-webhook` insert a row with
 *   `userId REFERENCES "User"("id")`, which acquires `FOR KEY SHARE` on the
 *   `"User"` row in PostgreSQL. Taking `lockUserRow` (`FOR UPDATE`) before
 *   `lockIntegrationChanges` preserves the canonical `lib/database/locks.ts`
 *   order (`User -> IntegrationChanges`) and prevents an AB-BA deadlock with
 *   concurrent commands (such as `update-token` with upload settings or
 *   tag/folder/profile deletions) that take `"User" FOR UPDATE` first.
 * - `update-token` with `profileId` or `uploadOptions` writes or clears upload
 *   settings, which must serialize with profile/tag/folder deletions on the
 *   account's row lock (`lockUploadProfiles` = `lockUserRow`).
 * - `rotate-token` waits for transfer URLs others hold. Deleting the account
 *   takes those in an order of its own, but only after the account's row.
 */
function locksUserRow(command: Command): boolean {
  if (
    command.action === 'create-token' ||
    command.action === 'connect-tool' ||
    command.action === 'create-webhook' ||
    command.action === 'rotate-token'
  )
    return true
  return (
    command.action === 'update-token' &&
    (command.profileId !== undefined || command.uploadOptions !== undefined)
  )
}

/** Whether a scope set requires MCP switch and role-permission validation. */
function scopesNeedAgentCheck(scopes: readonly ApiScope[]): boolean {
  return (
    scopes.includes(MCP_SCOPE) ||
    scopes.some((scope) => scope !== MCP_SCOPE && !scopeWorksOverApi(scope))
  )
}

/** Whether a command checks MCP switches or current role permissions inside the transaction. */
function checksRoleAuthority(command: Command): boolean {
  return (
    command.action === 'update-agent' ||
    ((command.action === 'create-token' || command.action === 'update-token') &&
      command.scopes !== undefined &&
      scopesNeedAgentCheck(command.scopes))
  )
}

type CommandResult = Awaited<ReturnType<typeof execute>>

/**
 * Run one command from the integrations screen. A created token or webhook
 * comes back with its secret, as does one whose secret was replaced; a
 * screenshot tool's connection comes back as the tool's file, which holds
 * the secret. Neither is ever shown again.
 *
 * An agent's call passes `within`, which gets the transaction once every lock
 * is held: it checks the agent's access again, runs the command, and turns
 * the result into its own answer before anything is saved.
 */
export function runIntegrationCommand(
  account: Account,
  body: unknown
): Promise<CommandResult>
export function runIntegrationCommand<Answer>(
  account: Account,
  body: unknown,
  within: (
    tx: Transaction,
    run: () => Promise<CommandResult>
  ) => Promise<Answer>
): Promise<Answer>
export async function runIntegrationCommand<Answer>(
  account: Account,
  body: unknown,
  within?: (
    tx: Transaction,
    run: () => Promise<CommandResult>
  ) => Promise<Answer>
): Promise<CommandResult | Answer> {
  const parsed = integrationCommand.safeParse(body)
  if (!parsed.success) throw invalidCommand()
  const command = parsed.data
  if (!hasPermission(account, commandPermission[command.action]))
    throw new HttpError(
      403,
      'You do not have permission to perform this action.'
    )
  // Resolve DNS before taking the account's locks.
  if (
    (command.action === 'create-webhook' ||
      command.action === 'update-webhook') &&
    command.url !== undefined
  )
    await resolveWebhookTarget(command.url)
  const userId = account.id
  return prisma.$transaction(async (tx) => {
    // Commands that validate MCP switches or role permissions take the shared
    // settings+role lock first (in `lib/database/locks.ts` order, before
    // `lockUserRow` and `lockIntegrationChanges`): turning MCP or
    // administration off (`lockSettings`) and changing or demoting roles
    // (`lockRoleChanges`) both take exclusive locks on those keys, so they
    // either commit before this read, and are seen by it, or wait until this
    // transaction commits.
    if (within || checksRoleAuthority(command)) await lockRoleChangesShared(tx)
    // Take the account's `"User"` row lock before `lockIntegrationChanges`
    // whenever the command inserts a row referencing `"User"` (`create-token`,
    // `connect-tool`, `create-webhook`), modifies token upload settings
    // (`update-token` with `profileId`/`uploadOptions`) or waits for transfer
    // URLs (`rotate-token`). This matches
    // `lib/database/locks.ts` order (`User -> IntegrationChanges`) so an
    // implicit PostgreSQL FK `FOR KEY SHARE` on `"User"` never deadlocks
    // against a concurrent transaction holding `"User" FOR UPDATE` while
    // waiting on `lockIntegrationChanges`.
    if (within || locksUserRow(command)) await lockUserRow(tx, userId)
    // Bound management changes across replicas, including test/retry admission.
    await lockIntegrationChanges(tx, userId)
    const run = () => execute(tx, userId, command)
    return within ? within(tx, run) : run()
  })
}

/** Carries out a command for the account. The caller holds its locks. */
async function execute(tx: Transaction, userId: string, command: Command) {
  switch (command.action) {
    case 'create-token':
      return createToken(tx, userId, command)
    case 'update-token':
      return updateToken(tx, userId, command)
    case 'revoke-token':
      return revokeToken(tx, userId, command.id)
    case 'delete-token':
      return deleteToken(tx, userId, command.id)
    case 'rotate-token':
      return rotateToken(tx, userId, command)
    case 'connect-tool':
      return connectTool(tx, userId, command)
    case 'create-webhook':
      return createWebhook(tx, userId, command)
    case 'update-webhook':
      return updateWebhook(tx, userId, command)
    case 'rotate-webhook-secret':
      return rotateWebhookSecret(tx, userId, command.id)
    case 'toggle-webhook':
      return toggleWebhook(tx, userId, command.id, command.enabled)
    case 'delete-webhook':
      return deleteWebhook(tx, userId, command.id)
    case 'test-webhook':
      return testWebhook(tx, userId, command.id)
    case 'retry-delivery':
      return retryDelivery(tx, userId, command.id)
    case 'disconnect-agent':
      return disconnectAgent(tx, userId, command.id)
    case 'update-agent':
      return updateAgent(tx, userId, command)
  }
}

const scopeLabels = (scopes: readonly ApiScope[]) =>
  scopes
    .map(
      (scope) =>
        `"${API_SCOPE_CATALOG.find((entry) => entry.scope === scope)?.label ?? scope}"`
    )
    .join(', ')

/**
 * Reads the account's current role permissions inside the transaction under
 * `lockRoleChangesShared`, never trusting a pre-transaction session snapshot.
 */
async function currentRoleSubject(
  tx: Transaction,
  userId: string,
  action: Command['action']
): Promise<PermissionSubject> {
  const access = await getUserAccess(userId, tx)
  if (!hasPermission(access, commandPermission[action]))
    throw new HttpError(
      403,
      'You do not have permission to perform this action.'
    )
  return access
}

/**
 * The rules for a token agents can use: one that carries Agent access or a
 * scope only the MCP server honors. Such a token exists only while the server
 * is on, always carries Agent access, and holds nothing the account's role
 * cannot use right now, as the form offers them. A token made only of REST
 * scopes never comes here, so those are created exactly as before.
 */
async function assertAgentScopes(
  tx: Transaction,
  userId: string,
  action: 'create-token' | 'update-token',
  scopes: readonly ApiScope[]
) {
  const agentOnly = scopes.filter(
    (scope) => scope !== MCP_SCOPE && !scopeWorksOverApi(scope)
  )
  if (!scopes.includes(MCP_SCOPE) && !agentOnly.length) return
  const { mcp } = (await readConfig(tx)).settings.general
  if (!mcp.enabled)
    throw new IntegrationError(
      'The MCP server is turned off on this instance, so tokens cannot have Agent access.'
    )
  if (!scopes.includes(MCP_SCOPE))
    throw new IntegrationError(
      `Agent access is needed for ${scopeLabels(agentOnly)}. Enable Agent access on the token, or remove ${agentOnly.length === 1 ? 'it' : 'them'}.`
    )
  assertAdminScopesAllowed(scopes, mcp.administration)
  const currentAccount = await currentRoleSubject(tx, userId, action)
  assertRoleAllows(currentAccount, scopes, mcp.administration)
}

/** Refuses an `admin:*` scope while administration through MCP is off. */
function assertAdminScopesAllowed(
  scopes: readonly ApiScope[],
  administration: boolean
) {
  const admin = scopes.filter(isAdminScope)
  if (admin.length && !administration)
    throw new IntegrationError(
      `Administration through MCP is turned off on this instance, so agents cannot have ${scopeLabels(admin)}. Remove ${admin.length === 1 ? 'it' : 'them'}, or ask an administrator to turn it on in Settings.`
    )
}

/** Refuses a scope the account's role cannot use right now, as the form offers them. */
function assertRoleAllows(
  account: PermissionSubject,
  scopes: readonly ApiScope[],
  administration: boolean
) {
  const unavailable = scopes.filter(
    (scope) =>
      !scopeAvailable(
        scope,
        (permission) => hasPermission(account, permission),
        true,
        administration
      )
  )
  if (unavailable.length)
    throw new IntegrationError(
      `Your role does not allow ${scopeLabels(unavailable)}. Remove ${unavailable.length === 1 ? 'it' : 'them'} and try again.`
    )
}

/** Refuses another live token once the account holds the most it may. */
async function assertTokenRoom(tx: Transaction, userId: string) {
  const active = await tx.apiToken.count({
    where: {
      userId,
      revokedAt: null,
      OR: [{ expiresAt: null }, { expiresAt: { gt: new Date() } }],
    },
  })
  if (active >= MAX_ACTIVE_TOKENS)
    throw new IntegrationError(
      `Delete a connection you no longer use before creating another (limit ${MAX_ACTIVE_TOKENS}).`
    )
}

const profileUnusable = () =>
  new IntegrationError(
    'Choose one of your upload profiles and enable the upload scope.'
  )
const settingsNeedUpload = () =>
  new IntegrationError(
    'Enable the upload scope to give this token upload settings.'
  )

/**
 * Settings with nothing chosen are no settings: a token carries its own only
 * when at least one is set, so a form that sends an empty set makes a token
 * whose requests can still choose their options.
 */
const chosen = (options: UploadProfileOptions | null | undefined) =>
  options && Object.keys(options).length ? options : null

/**
 * The upload settings a command asks a token to save, checked: the profile
 * is one of the account's, the tags and the folder are the account's, and
 * the token may upload at all. The caller holds `lockUploadProfiles`
 * whenever the command names a profile or settings.
 */
async function ownedUploadSettings(
  tx: Transaction,
  userId: string,
  uploads: boolean,
  input: {
    profileId?: string | null
    uploadOptions?: UploadProfileOptions | null
  }
) {
  if (input.profileId) {
    if (!uploads) throw profileUnusable()
    await findOwnedProfile(tx, userId, input.profileId, profileUnusable)
  }
  const options = chosen(input.uploadOptions)
  if (!options) return null
  if (!uploads) throw settingsNeedUpload()
  try {
    return await withOwnedReferences(tx, userId, options)
  } catch (error) {
    // A tag or a folder that is not the account's, worded as those services
    // word it, and never cached, like every refusal here.
    if (error instanceof HttpError && error.status < 500)
      throw new IntegrationError(error.message)
    throw error
  }
}

async function createToken(
  tx: Transaction,
  userId: string,
  input: z.infer<typeof createTokenCommand>
) {
  await assertAgentScopes(tx, userId, 'create-token', input.scopes)
  await assertTokenRoom(tx, userId)
  const options = await ownedUploadSettings(
    tx,
    userId,
    input.scopes.includes('files:upload'),
    input
  )
  const expiresAt = input.expiresAt ? new Date(input.expiresAt) : null
  const now = new Date()
  if (expiresAt && expiresAt <= now)
    throw new IntegrationError('Token expiration must be in the future.')
  // A token that can administer the instance must not outlive a season.
  // The form computes the date in the browser, whose clock may run a little
  // ahead, so the 90-day choice is allowed a few minutes of slack.
  if (
    holdsAdminScope(input.scopes) &&
    (!expiresAt ||
      expiresAt.getTime() >
        now.getTime() +
          ADMIN_TOKEN_MAX_DAYS * 24 * 60 * 60_000 +
          ADMIN_TOKEN_EXPIRY_LEEWAY_SECONDS * 1000)
  )
    throw new IntegrationError(
      `A token with administration permissions must expire within ${ADMIN_TOKEN_MAX_DAYS} days. Choose an earlier expiration date.`
    )
  const generated = createRandomApiToken()
  const token = await tx.apiToken.create({
    data: {
      userId,
      name: input.name,
      hash: generated.hash,
      scopes: [...new Set(input.scopes)],
      profileId: input.profileId,
      ...(options && { uploadOptions: options }),
      expiresAt,
    },
    select: tokenSelect,
  })
  return {
    token: tokenRow(token),
    secret: generated.token,
    secretKind: 'token',
  }
}

const TOKEN_GONE = 'Token not found or already revoked.'

/**
 * Changes a token without changing its secret. Whatever its owner could
 * create they can edit, with two exceptions that keep an edit from widening
 * a token that can administer the instance: no administration scope is ever
 * added, and the expiration of a token that holds one never moves later.
 * Both are granted only by creating a token, which dates it.
 */
async function updateToken(
  tx: Transaction,
  userId: string,
  input: z.infer<typeof updateTokenCommand>
) {
  const { id: _id, action: _action, ...changes } = input
  if (Object.values(changes).every((value) => value === undefined))
    throw invalidCommand()
  const current = await tx.apiToken.findFirst({
    where: { id: input.id, userId, revokedAt: null },
    select: tokenSelect,
  })
  if (!current) throw new IntegrationError(TOKEN_GONE)

  const nextScopes = input.scopes ? [...new Set(input.scopes)] : null
  if (nextScopes) {
    if (
      current.tool &&
      !(nextScopes.length === 1 && nextScopes[0] === 'files:upload')
    )
      throw new IntegrationError(
        'A screenshot tool connection only uploads files, so its permissions cannot change.'
      )
    const held = new Set(current.scopes)
    const added = nextScopes.filter(
      (scope) => isAdminScope(scope) && !held.has(scope)
    )
    if (added.length)
      throw new IntegrationError(
        `${scopeLabels(added)} can only be granted when a token is created. Remove ${added.length === 1 ? 'it' : 'them'}, or create a new token.`
      )
    // What it keeps and what it gains follow the rules of a new token.
    await assertAgentScopes(tx, userId, 'update-token', nextScopes)
  }

  const uploads = (nextScopes ?? current.scopes).includes('files:upload')
  const options = await ownedUploadSettings(tx, userId, uploads, input)
  // What the token keeps needs the upload scope as much as what it is given.
  if (!uploads) {
    if (input.profileId === undefined && current.profileId)
      throw profileUnusable()
    if (input.uploadOptions === undefined && current.uploadOptions !== null)
      throw settingsNeedUpload()
  }

  const now = new Date()
  let expiresAt: Date | null | undefined
  if (input.expiresAt !== undefined) {
    expiresAt = input.expiresAt ? new Date(input.expiresAt) : null
    if (expiresAt && expiresAt <= now)
      throw new IntegrationError('Token expiration must be in the future.')
    const later =
      current.expiresAt !== null &&
      (expiresAt === null || expiresAt > current.expiresAt)
    if (later && holdsAdminScope(current.scopes))
      throw new IntegrationError(
        'A token with administration permissions cannot have its expiration moved later. Choose an earlier date, or create a new token.'
      )
    // A token that had expired and works again counts as a new live token.
    if (current.expiresAt && current.expiresAt <= now)
      await assertTokenRoom(tx, userId)
  }

  const token = await tx.apiToken.update({
    where: { id: current.id },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(nextScopes && { scopes: nextScopes }),
      ...(input.profileId !== undefined && { profileId: input.profileId }),
      ...(input.uploadOptions !== undefined && {
        uploadOptions: options ?? Prisma.DbNull,
      }),
      ...(expiresAt !== undefined && { expiresAt }),
    },
    select: tokenSelect,
  })
  return { token: tokenRow(token) }
}

/**
 * Deletes transfer URLs of the account. One that another transaction holds at
 * that moment is passed over, as when a connection ends. Deleting the account
 * takes these rows in an order of its own, so waiting for one here, without
 * the account's row, could stop both.
 */
async function endTransfers(
  tx: Transaction,
  userId: string,
  which: Prisma.Sql
) {
  await tx.$executeRaw`
    WITH free AS MATERIALIZED (
      SELECT "id" FROM "AgentTransfer"
      WHERE "userId" = ${userId} AND ${which}
      ORDER BY "id" FOR UPDATE SKIP LOCKED
    )
    DELETE FROM "AgentTransfer" USING free
    WHERE "AgentTransfer"."id" = free."id"
  `
}

/**
 * Drops the one-time URLs that would still show the secret a token or webhook
 * had: it was replaced, or what it belonged to is gone. Whoever holds one is
 * deleting it: its own fetch, the sweep, or the account's deletion.
 */
const forgetSecrets = (tx: Transaction, userId: string, id: string) =>
  endTransfers(
    tx,
    userId,
    Prisma.sql`"kind" = 'secret' AND "options"->>'of' = ${id}`
  )

async function revokeToken(tx: Transaction, userId: string, id: string) {
  const { count } = await tx.apiToken.updateMany({
    where: { id, userId, revokedAt: null },
    data: { revokedAt: new Date() },
  })
  if (!count) throw new IntegrationError(TOKEN_GONE)
  await forgetSecrets(tx, userId, id)
  return { ok: true }
}

/**
 * Drops the transfer URLs an agent made with a token that is gone. Whoever
 * holds one is deleting it, or starting an upload with it. Left behind it
 * opens nothing, because every use reads the token again.
 */
const endTokenTransfers = (tx: Transaction, userId: string, id: string) =>
  endTransfers(tx, userId, Prisma.sql`"credential" = ${`token:${id}`}`)

/** Removes a token's row, live or revoked. Whatever used it stops at once. */
async function deleteToken(tx: Transaction, userId: string, id: string) {
  const { count } = await tx.apiToken.deleteMany({ where: { id, userId } })
  if (!count) throw new IntegrationError('Token not found.')
  await endTokenTransfers(tx, userId, id)
  await forgetSecrets(tx, userId, id)
  return { ok: true }
}

const isUploaderClient = (tool: string | null): tool is UploaderClientId =>
  tool !== null && (UPLOADER_CLIENT_IDS as string[]).includes(tool)

/**
 * A screenshot tool's file for a token's secret. The token carries its upload
 * settings itself, so the file names no profile. The file is the only place
 * the secret is ever written out.
 */
async function toolDownload(
  tx: Transaction,
  userId: string,
  tool: UploaderClientId,
  switches: Record<string, unknown> | undefined,
  secret: string,
  label: string
): Promise<UploaderFile> {
  const options = uploaderToolOptions(tool, switches)
  if (!options) throw invalidCommand()
  const account = await tx.user.findUnique({
    where: { id: userId },
    select: { name: true },
  })
  return uploaderFile(tool, options, {
    token: secret,
    label,
    accountName: account?.name ?? null,
  })
}

/**
 * Gives a token a new secret. The old one stops working when this commits,
 * and the transfer URLs an agent made with it go too. Nothing else about the
 * token changes: not what it may do, and not when it expires. A plain token
 * answers the new secret; a screenshot tool's connection answers the tool's
 * file again, which is how a lost file is replaced.
 */
async function rotateToken(
  tx: Transaction,
  userId: string,
  input: z.infer<typeof rotateTokenCommand>
) {
  const current = await tx.apiToken.findFirst({
    where: { id: input.id, userId, revokedAt: null },
    select: { id: true, name: true, tool: true },
  })
  if (!current) throw new IntegrationError(TOKEN_GONE)
  const tool = isUploaderClient(current.tool) ? current.tool : null
  // A tool's connection answers only as its file, never as a secret: one
  // for a tool this version cannot write a file for keeps the secret it has.
  if (current.tool && !tool)
    throw new IntegrationError(
      'This connection is for a screenshot tool this version of Flare does not know, so its file cannot be downloaded again. Delete it and connect the tool again.'
    )
  // Only a tool's connection has switches to read.
  if (!tool && input.toolOptions) throw invalidCommand()
  const generated = createRandomApiToken()
  // Written out before the secret is replaced, so a refusal replaces nothing.
  const download = tool
    ? await toolDownload(
        tx,
        userId,
        tool,
        input.toolOptions,
        generated.token,
        current.name
      )
    : null
  const token = await tx.apiToken.update({
    where: { id: current.id },
    data: { hash: generated.hash },
    select: tokenSelect,
  })
  // The token lives on, and a URL made with the old secret would with it. So
  // each is waited for, also one an upload is starting with.
  await tx.agentTransfer.deleteMany({
    where: { userId, credential: `token:${current.id}` },
  })
  await forgetSecrets(tx, userId, current.id)
  return download
    ? { token: tokenRow(token), download }
    : { token: tokenRow(token), secret: generated.token, secretKind: 'token' }
}

/**
 * Connects one screenshot tool: a named token of its own that only uploads,
 * answered as the tool's ready-to-use file. Each tool can be revoked without
 * stopping the others, which the account-wide upload token never allowed.
 */
async function connectTool(
  tx: Transaction,
  userId: string,
  input: z.infer<typeof connectToolCommand>
) {
  await assertTokenRoom(tx, userId)
  const options = await ownedUploadSettings(tx, userId, true, input)
  const generated = createRandomApiToken()
  const download = await toolDownload(
    tx,
    userId,
    input.tool,
    input.toolOptions,
    generated.token,
    input.name
  )
  const token = await tx.apiToken.create({
    data: {
      userId,
      name: input.name,
      hash: generated.hash,
      scopes: ['files:upload'],
      tool: input.tool,
      profileId: input.profileId,
      ...(options && { uploadOptions: options }),
    },
    select: tokenSelect,
  })
  return { token: tokenRow(token), download }
}

async function createWebhook(
  tx: Transaction,
  userId: string,
  input: z.infer<typeof createWebhookCommand>
) {
  if ((await tx.webhook.count({ where: { userId } })) >= MAX_WEBHOOKS)
    throw new IntegrationError(
      `Delete an unused webhook before creating another (limit ${MAX_WEBHOOKS}).`
    )
  const secret = createWebhookSecret()
  const webhook = await tx.webhook.create({
    data: {
      userId,
      name: input.name,
      url: input.url,
      secret: encryptSecret(secret, WEBHOOK_SECRET_PURPOSE),
    },
    select: webhookSelect,
  })
  return { webhook, secret, secretKind: 'webhook' }
}

async function ownedWebhook(tx: Transaction, userId: string, id: string) {
  // Serialize pause/delete with enqueue so paused receivers cannot acquire
  // a new pending event after their existing queue was cancelled.
  await lockWebhookQueue(tx, userId)
  const webhook = await tx.webhook.findFirst({ where: { id, userId } })
  if (!webhook) throw new IntegrationError('Webhook not found.')
  return webhook
}

async function toggleWebhook(
  tx: Transaction,
  userId: string,
  id: string,
  enabled: boolean
) {
  const webhook = await ownedWebhook(tx, userId, id)
  await tx.webhook.update({ where: { id: webhook.id }, data: { enabled } })
  if (!enabled)
    await tx.webhookDelivery.updateMany({
      where: {
        webhookId: webhook.id,
        status: { in: ['pending', 'processing'] },
      },
      data: { status: 'cancelled', leaseId: null, leaseUntil: null },
    })
  return { ok: true }
}

async function deleteWebhook(tx: Transaction, userId: string, id: string) {
  const webhook = await ownedWebhook(tx, userId, id)
  await tx.webhook.delete({ where: { id: webhook.id } })
  await forgetSecrets(tx, userId, webhook.id)
  return { ok: true }
}

/**
 * Renames a webhook or changes where it sends. Its secret and its queue
 * stay: deliveries still waiting go to the new address, which the caller has
 * already resolved, as a new webhook's is.
 */
async function updateWebhook(
  tx: Transaction,
  userId: string,
  input: z.infer<typeof updateWebhookCommand>
) {
  if (input.name === undefined && input.url === undefined)
    throw invalidCommand()
  const current = await ownedWebhook(tx, userId, input.id)
  const webhook = await tx.webhook.update({
    where: { id: current.id },
    data: {
      ...(input.name !== undefined && { name: input.name }),
      ...(input.url !== undefined && { url: input.url }),
    },
    select: webhookSelect,
  })
  return { webhook }
}

/**
 * Gives a webhook a new signing secret, answered once. Every delivery from
 * then on is signed with it, those already waiting included, so the receiver
 * needs it before it can verify another event.
 */
async function rotateWebhookSecret(
  tx: Transaction,
  userId: string,
  id: string
) {
  const current = await ownedWebhook(tx, userId, id)
  const secret = createWebhookSecret()
  const webhook = await tx.webhook.update({
    where: { id: current.id },
    data: { secret: encryptSecret(secret, WEBHOOK_SECRET_PURPOSE) },
    select: webhookSelect,
  })
  await forgetSecrets(tx, userId, current.id)
  return { webhook, secret, secretKind: 'webhook' }
}

async function assertQueueRoom(
  tx: Transaction,
  userId: string,
  webhookId: string
) {
  if (!(await webhooksWithQueueRoom(tx, userId, [webhookId])).length)
    throw new IntegrationError(
      'Webhook queue is full. Wait for pending deliveries or pause a stalled webhook.'
    )
}

async function testWebhook(tx: Transaction, userId: string, id: string) {
  const webhook = await ownedWebhook(tx, userId, id)
  if (!webhook.enabled)
    throw new IntegrationError('Enable this webhook before sending a test.')
  await assertQueueRoom(tx, userId, webhook.id)
  const recentTests = await tx.webhookDelivery.count({
    where: {
      webhookId: webhook.id,
      eventId: { startsWith: TEST_EVENT_PREFIX },
      createdAt: { gt: new Date(Date.now() - 3_600_000) },
    },
  })
  if (recentTests >= TESTS_PER_HOUR)
    throw new IntegrationError(
      'Webhook test limit reached. Try again in an hour.'
    )
  const payload = testEventPayload()
  await tx.webhookDelivery.create({
    data: { webhookId: webhook.id, eventId: payload.id, payload },
  })
  return { ok: true }
}

async function retryDelivery(tx: Transaction, userId: string, id: string) {
  await lockWebhookQueue(tx, userId)
  const delivery = await tx.webhookDelivery.findFirst({
    where: { id, status: 'failed', webhook: { userId, enabled: true } },
  })
  if (!delivery)
    throw new IntegrationError(
      'Only failed deliveries for enabled webhooks can be retried.'
    )
  if (delivery.updatedAt.getTime() > Date.now() - 60_000)
    throw new IntegrationError('Wait one minute before retrying this delivery.')
  await assertQueueRoom(tx, userId, delivery.webhookId)
  await tx.webhookDelivery.update({
    where: { id: delivery.id },
    data: {
      status: 'pending',
      attempts: 0,
      availableAt: new Date(),
      lastError: null,
      leaseId: null,
      leaseUntil: null,
    },
  })
  return { ok: true }
}

const AGENT_GONE = 'Agent not found or already disconnected.'

/**
 * A connection its owner may still change: theirs, not ended, and not past
 * the 30 days of an administration grant, which no edit brings back.
 */
const editable = (id: string, userId: string) => ({
  id,
  userId,
  revokedAt: null,
  NOT: pastGrant(),
})

/** Ends an agent's connection: every token it holds stops working at once. */
async function disconnectAgent(tx: Transaction, userId: string, id: string) {
  if (!(await revokeConnection(tx, { id, userId }, 'disconnected')))
    throw new IntegrationError(AGENT_GONE)
  return { ok: true }
}

/**
 * Changes what an agent that signed in may do. Like a token for agents, the
 * new set holds nothing the account's role cannot use right now. It never
 * holds Agent access: that marks a named token, and a sign-in cannot grant
 * it. The tokens the agent already has follow the change on their next
 * call, because what they can do is read from the connection every time.
 */
async function updateAgent(
  tx: Transaction,
  userId: string,
  input: z.infer<typeof updateAgentCommand>
) {
  const { mcp } = (await readConfig(tx)).settings.general
  if (!mcp.enabled)
    throw new IntegrationError(
      'The MCP server is turned off on this instance, so agent permissions cannot be changed.'
    )
  const ungrantable = input.scopes.filter(
    (scope) => !SIGN_IN_SCOPES.includes(scope)
  )
  if (ungrantable.length)
    throw new IntegrationError(
      `An agent that signed in cannot hold ${scopeLabels(ungrantable)}. Remove ${ungrantable.length === 1 ? 'it' : 'them'} and try again.`
    )
  assertAdminScopesAllowed(input.scopes, mcp.administration)
  const currentAccount = await currentRoleSubject(tx, userId, 'update-agent')
  assertRoleAllows(currentAccount, input.scopes, mcp.administration)
  // In catalog order, each once.
  const scopes = signInScopes(input.scopes)
  // The row first, as everything that ends or edits a connection takes it:
  // an upload publishing for it finishes before a permission is taken away.
  await lockConnection(tx, input.id)
  // An administration scope is granted only when the agent signs in, which
  // starts its 30 days. Editing can take one away but never add one.
  if (holdsAdminScope(scopes)) {
    const current = await tx.agentConnection.findFirst({
      where: editable(input.id, userId),
      select: { scopes: true },
    })
    if (!current) throw new IntegrationError(AGENT_GONE)
    const held = new Set(current.scopes)
    const added = [...new Set(input.scopes)].filter(
      (scope) => isAdminScope(scope) && !held.has(scope)
    )
    if (added.length)
      throw new IntegrationError(
        `${scopeLabels(added)} can only be granted when the agent signs in. Remove ${added.length === 1 ? 'it' : 'them'}, or disconnect the agent and connect it again.`
      )
  }
  const { count } = await tx.agentConnection.updateMany({
    where: editable(input.id, userId),
    data: { scopes },
  })
  if (!count) throw new IntegrationError(AGENT_GONE)
  return { ok: true }
}
