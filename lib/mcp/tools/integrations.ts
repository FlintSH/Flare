import type { Prisma } from '@prisma/client'
import * as z from 'zod'

import { setAuditOutcome, setAuditTarget } from '@/lib/audit'
import { HttpError } from '@/lib/http/errors'
import {
  API_SCOPES,
  API_SCOPE_CATALOG,
  type ApiScope,
  scopeWorksOverApi,
} from '@/lib/integrations/bearer-routes'
import { CONNECTION_NAME_MAX_LENGTH } from '@/lib/integrations/limits'
import {
  listIntegrations,
  runIntegrationCommand,
} from '@/lib/integrations/service'
import { loggers } from '@/lib/logger'
import type { ProfileCheck } from '@/lib/uploads/profiles'
import {
  UPLOADER_CLIENT_IDS,
  type UploaderClientId,
} from '@/lib/uploads/uploader-clients'

import type { AgentPrincipal } from '../auth'
import { compact } from '../results'
import { type ToolContext, ToolError, defineTool } from '../tool'
import {
  type OneTimeSecret,
  START_MINUTES,
  type SecretTool,
  createSecretUrl,
} from '../transfer'
import { profileProof } from './profile'
import { pickProfile, shellSafeOrigin } from './shared'
import { refuseFixedToken } from './upload-profiles'

const logger = loggers.api

type Integrations = Awaited<ReturnType<typeof listIntegrations>>
type StoredToken = Integrations['tokens'][number]
type StoredWebhook = Integrations['webhooks'][number]

/** What a token for the HTTP API can do; anything more is for agents. */
const TOKEN_SCOPES = API_SCOPES.filter(scopeWorksOverApi) as [
  ApiScope,
  ...ApiScope[],
]

const tokenSchema = z.object({
  id: z.string(),
  name: z.string(),
  scopes: z.array(z.string()),
  tool: z
    .string()
    .optional()
    .describe('The screenshot tool it was made for, whose uploads it sends'),
  profile: z
    .string()
    .optional()
    .describe('The upload profile everything uploaded with it uses'),
  own_upload_settings: z
    .boolean()
    .optional()
    .describe('It carries upload settings of its own'),
  created_at: z.string(),
  last_used_at: z.string().optional(),
  expires_at: z.string().optional(),
  ended: z
    .boolean()
    .optional()
    .describe('Expired or revoked, so it no longer works'),
  this_connection: z
    .boolean()
    .optional()
    .describe('This connection signs in with it'),
})

const webhookSchema = z.object({
  id: z.string(),
  name: z.string(),
  host: z
    .string()
    .describe('Where it sends; the full address can hold a secret'),
  enabled: z.boolean(),
  created_at: z.string(),
  failed_deliveries: z
    .number()
    .optional()
    .describe('Of the last 50 deliveries of all webhooks'),
  last_error: z.string().optional(),
})

const isEnded = (token: Pick<StoredToken, 'revokedAt' | 'expiresAt'>) =>
  Boolean(token.revokedAt || (token.expiresAt && token.expiresAt <= new Date()))

const tokenRow = (
  token: StoredToken,
  profiles: Integrations['profiles'],
  principal: AgentPrincipal
) =>
  compact({
    id: token.id,
    name: token.name,
    scopes: token.scopes,
    tool: token.tool ?? undefined,
    profile: token.profileId
      ? (profiles.find(({ id }) => id === token.profileId)?.name ??
        token.profileId)
      : undefined,
    own_upload_settings: Boolean(token.uploadOptions) || undefined,
    created_at: token.createdAt.toISOString(),
    last_used_at: token.lastUsedAt?.toISOString(),
    expires_at: token.expiresAt?.toISOString(),
    ended: isEnded(token) || undefined,
    this_connection: token.id === principal.user.apiToken?.id || undefined,
  })

const webhookRow = (
  webhook: StoredWebhook,
  deliveries: Integrations['deliveries'] = []
) => {
  const failed = deliveries.filter(
    ({ webhookId, status }) => webhookId === webhook.id && status === 'failed'
  )
  return compact({
    id: webhook.id,
    name: webhook.name,
    host: new URL(webhook.url).host,
    enabled: webhook.enabled,
    created_at: webhook.createdAt.toISOString(),
    failed_deliveries: failed.length || undefined,
    last_error: failed[0]?.lastError ?? undefined,
  })
}

const listIntegrationsTool = defineTool({
  name: 'list_integrations',
  description:
    'The API tokens, webhooks and connected agents of this account: what each may do or where it sends, when it was last used, and whether webhook deliveries are failing. Secrets are never shown. The three lists hold what the role of the account lets it manage.',
  input: z.strictObject({}),
  output: z.object({
    tokens: z.array(tokenSchema).optional(),
    webhooks: z.array(webhookSchema).optional(),
    agents: z
      .array(
        z.object({
          id: z.string(),
          name: z.string(),
          scopes: z.array(z.string()),
          connected_at: z.string(),
          last_used_at: z.string().optional(),
          this_connection: z.boolean().optional(),
        })
      )
      .optional()
      .describe('Agents that signed in; one with a token is under `tokens`'),
  }),
  async run(_args, { principal }) {
    const { user } = principal
    const { tokens, webhooks, deliveries, profiles, connections } =
      await listIntegrations(user)
    return {
      structured: compact({
        tokens: principal.can('tokens.manage')
          ? tokens.map((token) => tokenRow(token, profiles, principal))
          : undefined,
        webhooks: principal.can('webhooks.manage')
          ? webhooks.map((webhook) => webhookRow(webhook, deliveries))
          : undefined,
        agents: connections?.map((agent) =>
          compact({
            id: agent.id,
            name: agent.clientName,
            scopes: agent.scopes,
            connected_at: agent.createdAt.toISOString(),
            last_used_at: agent.lastUsedAt?.toISOString(),
            this_connection: agent.id === user.agentConnection?.id || undefined,
          })
        ),
      }),
    }
  },
})

/** The one of `rows` an argument names, by ID or by a name only one of them has. */
function pick<Row extends { id: string; name: string }>(
  rows: readonly Row[],
  value: string,
  what: string
): Row {
  const wanted = value.trim()
  const exact = rows.find(({ id }) => id === wanted)
  if (exact) return exact
  const named = rows.filter(
    ({ name }) => name.toLowerCase() === wanted.toLowerCase()
  )
  if (named.length === 1) return named[0]
  throw new ToolError(
    named.length
      ? `Several ${what}s are called "${value}". Use the ID from list_integrations.`
      : `No ${what} matches "${value}". Call list_integrations to see them.`
  )
}

/** Where a new secret is fetched, for the answer of the tools that make one. */
const secretFields = {
  secret_url: z
    .string()
    .optional()
    .describe(
      `Answers the new secret once, within ${START_MINUTES} minutes, without signing in`
    ),
  secret_url_expires_at: z.string().optional(),
  secret_file: z
    .string()
    .optional()
    .describe('What to call the file that `secret_url` answers'),
}

const SECRET_RULE = `Its secret never passes through this conversation: \`secret_url\` answers it once, within ${START_MINUTES} minutes. Save it straight to where it is used, for example with \`curl -fsS "<secret_url>" -o <file>\`, and do not print it; or give the link to the person who asked. If it is lost, call again with \`new_secret: true\``

/**
 * The permissions this connection can't give a token. A token outlives the
 * call and works without it, so it may do no more than the connection.
 */
function lacking(principal: AgentPrincipal, scopes: readonly string[]) {
  const held = new Set(principal.scopes)
  return [...new Set(scopes)].filter(
    (scope) => !scopeWorksOverApi(scope) || !held.has(scope)
  )
}

/** Refuses to touch a token that can do more than this connection may give. */
function refuseBeyond(principal: AgentPrincipal, scopes: readonly string[]) {
  const beyond = lacking(principal, scopes)
  if (beyond.length)
    throw new ToolError(
      `This connection cannot change this token or give it that: ${beyond.join(', ')} ${beyond.length === 1 ? 'is' : 'are'} beyond what it may give an API token. The account owner can, in Flare under Profile, Integrations.`,
      'denied'
    )
}

/** What a token whose own uploads are fixed may not do: make one whose are not. */
const refuseFixed = (
  principal: AgentPrincipal,
  tx?: Prisma.TransactionClient
) => refuseFixedToken(principal, 'create or change API tokens', tx)

/**
 * Runs a command of the integrations screen for an agent: with its access
 * checked again in the transaction that saves, by `allowed` where the command
 * needs more than its tool does, and any new secret put behind a one-time URL
 * there rather than answered.
 */
async function command(
  { principal, origin, recheck }: ToolContext,
  tool: SecretTool | 'delete_integration',
  body: { action: string } & Record<string, unknown>,
  allowed: ProfileCheck = recheck
) {
  return runIntegrationCommand(principal.user, body, async (tx, run) => {
    await allowed(tx)
    if (tool === 'save_api_token') await refuseFixed(principal, tx)
    const result = await run()
    const made = result as Partial<{
      token: StoredToken
      webhook: StoredWebhook
      download: OneTimeSecret
      secret: string
      secretKind: string
    }>
    // Since the call began, the owner may have given the token more, or left
    // this connection with less than the token would have.
    if (made.token) {
      refuseBeyond(principal, made.token.scopes)
      await recheck(tx, made.token.scopes)
    }
    const secret =
      made.download ??
      (made.secret && {
        content: `${made.secret}\n`,
        contentType: 'text/plain',
        filename: `flare-${made.secretKind}.txt`,
      })
    const of = made.token ?? made.webhook
    if (!secret || !of || tool === 'delete_integration')
      return { result, fetch: undefined }
    const { url, expires_at } = await createSecretUrl(
      tx,
      principal,
      origin,
      tool,
      secret,
      of.id
    )
    return {
      result,
      fetch: {
        secret_url: url,
        secret_url_expires_at: expires_at,
        secret_file: secret.filename,
      },
    }
  })
}

const labels = (scopes: readonly string[]) =>
  scopes
    .map(
      (scope) =>
        `"${API_SCOPE_CATALOG.find((entry) => entry.scope === scope)?.label ?? scope}" (${scope})`
    )
    .join(' and ')

const saveApiToken = defineTool({
  name: 'save_api_token',
  description: `Create an API token, or change one named as \`token\`. A token signs scripts, apps and screenshot tools in to Flare's HTTP API. By default it only uploads; bind it to an upload \`profile\` so everything sent with it gets that profile's tags, folder, visibility and expiry (create the profile with save_upload_profile first). Set \`tool\` for a ready-to-use file for ShareX, iTake, Flameshot, Spectacle or a Bash script in place of a bare token. ${SECRET_RULE}, which stops the old one. A token can hold no permission this connection lacks, and only one within those permissions can be changed here. Tokens for agents, which use MCP, are made in Flare under Profile, Integrations.`,
  input: z.strictObject({
    token: z
      .string()
      .max(200)
      .optional()
      .describe('The token to change: its ID or name. Leave out to create one'),
    name: z
      .string()
      .max(CONNECTION_NAME_MAX_LENGTH)
      .optional()
      .describe(
        'What to call it, such as "Work laptop". Required for a new one'
      ),
    scopes: z
      .array(z.enum(TOKEN_SCOPES))
      .min(1)
      .optional()
      .describe('What the token may do; files:upload alone unless given'),
    profile: z
      .string()
      .max(200)
      .optional()
      .describe(
        'The upload profile to bind it to, by name or ID; "none" for no profile'
      ),
    tool: z
      .enum(UPLOADER_CLIENT_IDS as [UploaderClientId, ...UploaderClientId[]])
      .optional()
      .describe('For a new token: make it as this tool’s own file'),
    tool_options: z
      .strictObject({
        useWayland: z.boolean().optional(),
        useCompositor: z.boolean().optional().describe('Flameshot on Hyprland'),
        scriptType: z.enum(['screenshot', 'recording']).optional(),
        includePointer: z.boolean().optional(),
        captureMode: z.string().optional(),
        recordingMode: z.string().optional(),
      })
      .optional()
      .describe(
        'For a Flameshot or Spectacle file; the tool’s defaults apply to what is left out'
      ),
    expires_at: z
      .string()
      .datetime({ offset: true })
      .nullable()
      .optional()
      .describe(
        'When it stops working, as an ISO 8601 time. Never unless given; null removes an end'
      ),
    new_secret: z
      .boolean()
      .optional()
      .describe(
        'For an existing token: replace its secret. Whatever uses the old one stops working'
      ),
  }),
  output: z.object({
    token: tokenSchema,
    created: z.boolean(),
    ...secretFields,
  }),
  async run(args, context) {
    const { principal, origin } = context
    const { user } = principal
    shellSafeOrigin(origin)
    await refuseFixed(principal)
    const { tokens, profiles } = await listIntegrations(user)
    const profileId =
      args.profile === undefined
        ? undefined
        : await pickProfile(user.id, args.profile)
    const expiresAt = args.expires_at && new Date(args.expires_at).toISOString()

    if (args.token === undefined) {
      if (!args.name?.trim())
        throw new ToolError(
          'Give the new token a `name`, or say which `token` to change.'
        )
      if (args.new_secret)
        throw new ToolError('`new_secret` is for an existing `token`.')
      if (args.tool && (args.scopes || args.expires_at))
        throw new ToolError(
          'A token made for a `tool` only uploads and does not expire: leave out `scopes` and `expires_at`.'
        )
      if (args.tool_options && !args.tool)
        throw new ToolError(
          '`tool_options` are for a `tool`: say which one to make the file for.'
        )
      const scopes = args.scopes ?? ['files:upload']
      const missing = lacking(principal, scopes)
      if (missing.length)
        throw new ToolError(
          `This connection does not hold ${labels(missing)}, so it cannot give it to a token.`,
          'denied'
        )
      const { result, fetch } = await command(context, 'save_api_token', {
        ...(args.tool
          ? {
              action: 'connect-tool',
              tool: args.tool,
              toolOptions: args.tool_options,
            }
          : { action: 'create-token', scopes, expiresAt }),
        name: args.name,
        profileId,
      })
      const { token } = result as { token: StoredToken }
      setAuditTarget({ type: 'token', id: token.id, name: token.name })
      return {
        structured: compact({
          token: tokenRow(token, profiles, principal),
          created: true,
          ...fetch,
        }),
      }
    }

    const current = pick(
      tokens.filter((token) => !token.revokedAt),
      args.token,
      'API token'
    )
    setAuditTarget({ type: 'token', id: current.id, name: current.name })
    if (args.tool)
      throw new ToolError(
        '`tool` is for a new token. To get the file of an existing one again, set `new_secret: true`.'
      )
    if (args.tool_options && !(args.new_secret && current.tool))
      throw new ToolError(
        `\`tool_options\` go into a screenshot tool's file, which is made again with \`new_secret: true\`.${
          current.tool ? '' : ' This token was not made for a tool.'
        }`
      )
    refuseBeyond(principal, [...current.scopes, ...(args.scopes ?? [])])
    // A null here is a change too: no profile, or no end.
    const changes = {
      name: args.name,
      scopes: args.scopes,
      profileId,
      expiresAt,
    }
    const changing = Object.values(changes).some((value) => value !== undefined)
    if (args.new_secret && changing)
      throw new ToolError(
        'Replace the secret in a call of its own: `token` and `new_secret` only.'
      )
    if (!args.new_secret && !changing)
      throw new ToolError(
        'Nothing to change. Give a `name`, `scopes`, `profile`, `expires_at` or `new_secret`.'
      )
    const { result, fetch } = await command(
      context,
      'save_api_token',
      args.new_secret
        ? {
            action: 'rotate-token',
            id: current.id,
            ...(current.tool && { toolOptions: args.tool_options }),
          }
        : { action: 'update-token', id: current.id, ...changes },
      // Another profile changes what everything sent with the token does.
      profileId === undefined
        ? undefined
        : await profileProof(
            context,
            (state) => ({
              ...state,
              token: state.token && { ...state.token, profileId },
            }),
            current.id
          )
    )
    return {
      structured: compact({
        token: tokenRow(
          (result as { token: StoredToken }).token,
          profiles,
          principal
        ),
        created: false,
        ...fetch,
      }),
    }
  },
})

const PART_FAILED =
  'Flare could not do part of this. Call list_integrations to see how the webhook stands before trying again.'

/** Whether the audit log shows this refusal as a denial, as for a whole call. */
const isDenial = (error: unknown) =>
  error instanceof ToolError
    ? error.outcome === 'denied'
    : error instanceof HttpError &&
      (error.status === 401 || error.status === 403)

const saveWebhook = defineTool({
  name: 'save_webhook',
  description: `Create a webhook, or change one named as \`webhook\`. Flare sends it a signed request each time an upload to this account is finished. Creating one makes its signing secret. ${SECRET_RULE.replace('Its secret', 'That secret')}. \`enabled: false\` pauses it and drops what is waiting. \`test: true\` sends a test event, and \`retry_failed: true\` sends the last failed deliveries again. An address of a private network is refused. It is told about every upload, so creating one, changing its \`url\` or setting \`enabled: true\` needs a connection that may read files.`,
  input: z.strictObject({
    webhook: z
      .string()
      .max(200)
      .optional()
      .describe(
        'The webhook to change: its ID or name. Leave out to create one'
      ),
    name: z.string().max(CONNECTION_NAME_MAX_LENGTH).optional(),
    url: z.string().max(2048).optional().describe('Where it sends events'),
    enabled: z.boolean().optional(),
    new_secret: z
      .boolean()
      .optional()
      .describe(
        'Replace the signing secret; the receiver needs the new one at once'
      ),
    test: z.boolean().optional(),
    retry_failed: z.boolean().optional(),
  }),
  output: z.object({
    webhook: webhookSchema,
    created: z.boolean(),
    ...secretFields,
    test_sent: z.boolean().optional(),
    retried: z.number().optional().describe('Failed deliveries sent again'),
    note: z.string().optional().describe('What was not done, and why'),
  }),
  async run(args, context) {
    const { principal, origin } = context
    const { user } = principal
    shellSafeOrigin(origin)
    const { webhooks, deliveries } = await listIntegrations(user)
    const creating = args.webhook === undefined
    if (creating && (!args.name?.trim() || !args.url))
      throw new ToolError(
        'A new webhook needs a `name` and a `url`. To change one, say which `webhook`.'
      )
    const { webhook: _named, ...changes } = args
    if (!Object.values(changes).some((value) => value !== undefined))
      throw new ToolError(
        'Nothing to change. Give a `name`, `url`, `enabled`, `new_secret`, `test` or `retry_failed`.'
      )
    if (args.url !== undefined || args.enabled)
      context.requireEffect('report_uploads')
    const run = (body: { action: string } & Record<string, unknown>) =>
      command(context, 'save_webhook', body)

    let current = creating ? null : pick(webhooks, args.webhook!, 'webhook')
    if (current)
      setAuditTarget({ type: 'webhook', id: current.id, name: current.name })
    let fetch: Awaited<ReturnType<typeof command>>['fetch']
    if (!current) {
      const made = await run({
        action: 'create-webhook',
        name: args.name,
        url: args.url,
      })
      current = (made.result as { webhook: StoredWebhook }).webhook
      fetch = made.fetch
      setAuditTarget({ type: 'webhook', id: current.id, name: current.name })
    } else if (args.name !== undefined || args.url !== undefined) {
      const { result } = await run({
        action: 'update-webhook',
        id: current.id,
        ...compact({ name: args.name, url: args.url }),
      })
      current = (result as { webhook: StoredWebhook }).webhook
    }

    // Each of these is a change of its own. One that is refused does not undo
    // the ones before it, whose answer may hold the only link to a secret.
    let done = creating || args.name !== undefined || args.url !== undefined
    const problems: { error: unknown; says: string }[] = []
    const attempt = async (step: () => Promise<unknown>) => {
      try {
        await step()
        done = true
        return true
      } catch (error) {
        const refused =
          error instanceof ToolError ||
          (error instanceof HttpError && error.status < 500)
        if (!refused)
          logger.error('Part of save_webhook failed', error as Error)
        problems.push({ error, says: refused ? error.message : PART_FAILED })
        return false
      }
    }
    const { id } = current
    if (args.new_secret && !creating)
      await attempt(async () => {
        ;({ fetch } = await run({ action: 'rotate-webhook-secret', id }))
      })
    if (args.enabled !== undefined && args.enabled !== current.enabled)
      if (
        await attempt(() =>
          run({ action: 'toggle-webhook', id, enabled: args.enabled })
        )
      )
        current = { ...current, enabled: args.enabled }
    const tested =
      args.test && (await attempt(() => run({ action: 'test-webhook', id })))
    let retried: number | undefined
    if (args.retry_failed) {
      retried = 0
      for (const delivery of deliveries)
        if (
          delivery.webhookId === id &&
          delivery.status === 'failed' &&
          // react-doctor-disable-next-line react-doctor/async-await-in-loop -- each retry is counted against the queue before the next
          (await attempt(() =>
            run({ action: 'retry-delivery', id: delivery.id })
          ))
        )
          retried++
    }
    if (problems.length && !done) throw problems[0].error
    if (problems.some(({ error }) => isDenial(error))) setAuditOutcome('denied')
    return {
      structured: compact({
        webhook: webhookRow(current),
        created: creating,
        ...fetch,
        test_sent: args.test ? Boolean(tested) : undefined,
        retried,
        note: problems.length
          ? [...new Set(problems.map(({ says }) => says))].join(' ')
          : undefined,
      }),
    }
  },
})

const deleteIntegration = defineTool({
  name: 'delete_integration',
  description:
    'Delete an API token or a webhook, or disconnect an agent. Whatever used it stops working at once, and it cannot be restored. Name exactly one, by ID or name from list_integrations. The connection this call is made with cannot delete itself; its owner does that in Flare under Profile, Integrations.',
  input: z.strictObject({
    token: z.string().max(200).optional(),
    webhook: z.string().max(200).optional(),
    agent: z.string().max(200).optional(),
  }),
  output: z.object({
    deleted: z.enum(['token', 'webhook', 'agent']),
    id: z.string(),
    name: z.string(),
  }),
  async run(args, context) {
    const { principal } = context
    const { user } = principal
    const given = (['token', 'webhook', 'agent'] as const).filter(
      (kind) => args[kind] !== undefined
    )
    if (given.length !== 1)
      throw new ToolError(
        'Name exactly one: a `token`, a `webhook` or an `agent`.'
      )
    const [kind] = given
    context.requireEffect(kind)
    const { tokens, webhooks, connections = [] } = await listIntegrations(user)
    const row =
      kind === 'token'
        ? pick(tokens, args.token!, 'API token')
        : kind === 'webhook'
          ? pick(webhooks, args.webhook!, 'webhook')
          : pick(
              connections.map(({ id, clientName }) => ({
                id,
                name: clientName,
              })),
              args.agent!,
              'agent'
            )
    if (row.id === user.apiToken?.id || row.id === user.agentConnection?.id)
      throw new ToolError(
        'This is the connection you are using. Its owner can end it in Flare under Profile, Integrations.',
        'denied'
      )
    setAuditTarget({
      type: kind === 'agent' ? 'agent_connection' : kind,
      id: row.id,
      name: row.name,
    })
    await command(context, 'delete_integration', {
      action: {
        token: 'delete-token',
        webhook: 'delete-webhook',
        agent: 'disconnect-agent',
      }[kind],
      id: row.id,
    })
    return { structured: { deleted: kind, id: row.id, name: row.name } }
  },
})

export const integrationTools = [
  listIntegrationsTool,
  saveApiToken,
  saveWebhook,
  deleteIntegration,
]
