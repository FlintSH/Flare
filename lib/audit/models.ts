import type { Prisma } from '@prisma/client'

type Row = Record<string, unknown>
export type Words<
  S extends string,
  Acc extends string = never,
> = S extends `${infer W} ${infer R}` ? Words<R, Acc | W> : Acc | S

export interface AuditedModel {
  category: string
  /** The events' `targetType`, and the start of their action, such as `file.update`. */
  target: string
  /** Columns copied into `before` and `after` snapshots. */
  fields: readonly string[]
  /**
   * Request counters. Each view, download, or click already records its
   * request outcome, so an update that only increments these is not a
   * separate change event.
   */
  counters?: readonly string[]
  /** Columns identifying a row, when it has no `id`. The first is the event's target ID. */
  keys?: readonly string[]
  /** Read for the event itself; never copied into snapshots. */
  select?: Row
  /**
   * Role assignments are part of the record: single-row writes read its role
   * IDs into the snapshots, and requested assignments are recorded as `roleIds`.
   */
  roles?: true
  /** The event's target name, when it isn't the `name` column. */
  name?: (row: Row) => unknown
  /** Details for an event about `row`, the record a write returned or deleted. */
  details?: (row: Row, before: Row | undefined, operation: string) => Row
  /** Whether a write's data records a failed attempt, which makes its event a failure. */
  failed?: (data: Row) => boolean
}

/** Values are compared only in memory; configuration values never enter the log. */
function changedSettings(
  before: unknown,
  after: unknown,
  prefix = '',
  depth = 0
): string[] {
  if (JSON.stringify(before) === JSON.stringify(after)) return []
  if (!after || typeof after !== 'object' || Array.isArray(after) || depth >= 5)
    return prefix ? [prefix] : []
  const previous = before && typeof before === 'object' ? (before as Row) : {}
  return Array.from(
    new Set([...Object.keys(previous), ...Object.keys(after)])
  ).flatMap((key) => {
    if (!/^[a-zA-Z][a-zA-Z0-9_]{0,70}$/.test(key)) return []
    return changedSettings(
      previous[key],
      (after as Row)[key],
      prefix ? `${prefix}.${key}` : key,
      depth + 1
    )
  })
}

function deliveryFailed(data: Row) {
  return (
    data.status === 'failed' ||
    (data.status !== 'cancelled' &&
      typeof data.lastError === 'string' &&
      data.lastError.length > 0)
  )
}

const model = (
  category: string,
  target: string,
  fields: string,
  extra?: Omit<AuditedModel, 'category' | 'target' | 'fields'>
): AuditedModel => ({ category, target, fields: fields.split(' '), ...extra })

const unauditedGroups = [
  'RecoveryCode PasskeyRecoveryCode EmailToken AuthChallenge AuthRateLimit EmailRateLimit LoginAttempt BrowserSession StorageDeletion Event AuditEvent VideoFrame Thumbnail',
  'FileVisualIndex SearchIndexFailure SearchIndexActivity AgentTransfer DataExport OAuthClient OAuthCode AgentToken',
] as const
type CheckModels<T extends Prisma.ModelName> = T
const unaudited = Object.fromEntries(
  unauditedGroups.flatMap((group) =>
    group.split(' ').map((name) => [name, null])
  )
) as Record<CheckModels<Words<(typeof unauditedGroups)[number]>>, null>

/**
 * Every model, and whether and how its writes are audited. A model added to
 * the schema doesn't compile until it has an entry here.
 */
export const auditedModels: Record<Prisma.ModelName, AuditedModel | null> = {
  File: model(
    'files',
    'file',
    'id name userId mimeType size visibility folderId isPaste isOcrProcessed ocrConfidence views downloads',
    { counters: ['views', 'downloads'] }
  ),
  VaultFolder: model('folders', 'folder', 'id name userId parentId'),
  VaultTag: model('tags', 'tag', 'id name userId'),
  VaultFileTag: model('tags', 'file_tag', 'fileId tagId excluded', {
    keys: ['fileId', 'tagId'],
    select: {
      file: { select: { name: true } },
      tag: { select: { name: true } },
    },
    name: (row) => (row.file as Row | undefined)?.name,
    details: (row) =>
      typeof (row.tag as Row | undefined)?.name === 'string'
        ? { tagName: (row.tag as Row).name }
        : {},
  }),
  User: model('accounts', 'user', 'id name', { roles: true }),
  Role: model('roles', 'role', 'id name permissions position systemKey'),
  Config: model('settings', 'setting', 'id key', {
    // Used only to find the changed key paths, never copied into details.
    select: { value: true },
    name: (row) => row.key,
    details: (row, before, operation) =>
      operation.startsWith('delete')
        ? {}
        : { settingsKeys: changedSettings(before?.value, row.value) },
  }),
  // Token values and their digests never enter audit details.
  Invite: model(
    'invites',
    'invite',
    'id note creatorId maxUses uses expiresAt revokedAt',
    { name: (row) => row.note || undefined }
  ),
  ApiToken: model(
    'tokens',
    'token',
    'id name userId scopes expiresAt revokedAt'
  ),
  UploadProfile: model('profiles', 'upload_profile', 'id name userId'),
  Webhook: model('webhooks', 'webhook', 'id name userId enabled'),
  WebhookDelivery: model('webhooks', 'delivery', 'id eventId status attempts', {
    failed: deliveryFailed,
  }),
  MailOutbox: model('email', 'mail', 'id userId purpose status attempts', {
    failed: deliveryFailed,
  }),
  ShortenedUrl: model('links', 'link', 'id userId clicks', {
    counters: ['clicks'],
  }),
  Passkey: model('authentication', 'passkey', 'id name userId'),
  // An agent signed in through the browser: connected, permissions edited,
  // disconnected or revoked. Its tokens never enter the log.
  AgentConnection: model(
    'authentication',
    'agent_connection',
    'id clientName clientId userId scopes revokedAt revokedReason',
    { name: (row) => row.clientName }
  ),
  // Not audited: credentials, challenges, counters, derived media, and OAuth
  // tokens (their connection is audited above).
  ...unaudited,
}
