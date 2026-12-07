import type { Prisma } from '@prisma/client'

type Row = Record<string, unknown>

/** How writes to one model become audit events. */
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

/**
 * Every model, and whether and how its writes are audited. A model added to
 * the schema doesn't compile until it has an entry here.
 */
export const auditedModels: Record<Prisma.ModelName, AuditedModel | null> = {
  File: {
    category: 'files',
    target: 'file',
    fields: [
      'id',
      'name',
      'userId',
      'mimeType',
      'size',
      'visibility',
      'folderId',
      'isPaste',
      'isOcrProcessed',
      'ocrConfidence',
      'views',
      'downloads',
    ],
    counters: ['views', 'downloads'],
  },
  VaultFolder: {
    category: 'folders',
    target: 'folder',
    fields: ['id', 'name', 'userId', 'parentId'],
  },
  VaultTag: {
    category: 'tags',
    target: 'tag',
    fields: ['id', 'name', 'userId'],
  },
  VaultFileTag: {
    category: 'tags',
    target: 'file_tag',
    fields: ['fileId', 'tagId', 'excluded'],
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
  },
  User: {
    category: 'accounts',
    target: 'user',
    fields: ['id', 'name'],
    roles: true,
  },
  Role: {
    category: 'roles',
    target: 'role',
    fields: ['id', 'name', 'permissions', 'position', 'systemKey'],
  },
  Config: {
    category: 'settings',
    target: 'setting',
    fields: ['id', 'key'],
    // Used only to find the changed key paths, never copied into details.
    select: { value: true },
    name: (row) => row.key,
    details: (row, before, operation) =>
      operation.startsWith('delete')
        ? {}
        : { settingsKeys: changedSettings(before?.value, row.value) },
  },
  // Token values and their digests never enter audit details.
  Invite: {
    category: 'invites',
    target: 'invite',
    fields: [
      'id',
      'note',
      'creatorId',
      'maxUses',
      'uses',
      'expiresAt',
      'revokedAt',
    ],
    name: (row) => row.note || undefined,
  },
  ApiToken: {
    category: 'tokens',
    target: 'token',
    fields: ['id', 'name', 'userId', 'scopes', 'expiresAt', 'revokedAt'],
  },
  UploadProfile: {
    category: 'profiles',
    target: 'upload_profile',
    fields: ['id', 'name', 'userId'],
  },
  Webhook: {
    category: 'webhooks',
    target: 'webhook',
    fields: ['id', 'name', 'userId', 'enabled'],
  },
  WebhookDelivery: {
    category: 'webhooks',
    target: 'delivery',
    fields: ['id', 'eventId', 'status', 'attempts'],
    failed: deliveryFailed,
  },
  MailOutbox: {
    category: 'email',
    target: 'mail',
    fields: ['id', 'userId', 'purpose', 'status', 'attempts'],
    failed: deliveryFailed,
  },
  ShortenedUrl: {
    category: 'links',
    target: 'link',
    fields: ['id', 'userId', 'clicks'],
    counters: ['clicks'],
  },
  Passkey: {
    category: 'authentication',
    target: 'passkey',
    fields: ['id', 'name', 'userId'],
  },
  // An agent signed in through the browser: connected, permissions edited,
  // disconnected or revoked. Its tokens never enter the log.
  AgentConnection: {
    category: 'authentication',
    target: 'agent_connection',
    fields: [
      'id',
      'clientName',
      'clientId',
      'userId',
      'scopes',
      'revokedAt',
      'revokedReason',
    ],
    name: (row) => row.clientName,
  },
  // Installed, updated, turned on or off, paused, resumed, moved, removed. A
  // settings change records which fields changed, never their values.
  Plugin: {
    category: 'plugins',
    target: 'plugin',
    fields: [
      'id',
      'key',
      'name',
      'version',
      'sourceHash',
      'status',
      'audience',
      'position',
      'pausedAt',
      'actionsPausedAt',
    ],
    counters: ['uploadFailures', 'backgroundFailures', 'actionFailures'],
    select: { settings: true },
    details: (row, before, operation) =>
      operation.startsWith('delete')
        ? {}
        : { settingsKeys: changedSettings(before?.settings, row.settings) },
  },
  // A plugin waiting for review: who saved it, through which agent or as a
  // suggestion, and the source it holds, by hash. Installing or applying it is audited on Plugin.
  PluginDraft: {
    category: 'plugins',
    target: 'plugin_draft',
    fields: [
      'id',
      'pluginId',
      'key',
      'name',
      'version',
      'sourceHash',
      'authorId',
      'via',
      'suggested',
    ],
    name: (row) => row.name,
  },
  // A person turning a plugin on or off for themselves, changing their
  // settings (which fields, never the values), and its pauses and resumes
  // for them.
  PluginUser: {
    category: 'plugins',
    target: 'plugin_user',
    fields: ['pluginId', 'userId', 'on', 'pausedAt', 'actionsPausedAt'],
    keys: ['pluginId', 'userId'],
    counters: ['uploadFailures', 'backgroundFailures', 'actionFailures'],
    select: { settings: true, plugin: { select: { name: true } } },
    name: (row) => (row.plugin as Row | undefined)?.name,
    details: (row, before, operation) =>
      operation.startsWith('delete')
        ? {}
        : { settingsKeys: changedSettings(before?.settings, row.settings) },
  },
  // A plugin's runs are its Activity, apart from the log. What a run changed
  // is audited by the writes it made, named for the plugin.
  PluginRun: null,
  // What a background hook keeps for each person: the plugin's own data,
  // which, like its log, stays out of the log.
  PluginStore: null,
  // A question asked before an action that sends requests, kept two
  // minutes; the run it allows is in the plugin's Activity.
  PluginConfirmation: null,
  // Not audited. Credentials and sign-in challenges stay out of the log, and
  // rate limits are counters. Sign-ins, sessions, storage cleanup and file
  // expiry jobs record their own events. Nothing writes event handlers any
  // more, and the log doesn't record writes to itself. Video frames are made
  // from a file when its preview is asked for, which that request records.
  RecoveryCode: null,
  PasskeyRecoveryCode: null,
  EmailToken: null,
  AuthChallenge: null,
  AuthRateLimit: null,
  EmailRateLimit: null,
  LoginAttempt: null,
  BrowserSession: null,
  StorageDeletion: null,
  Event: null,
  EventHandler: null,
  AuditEvent: null,
  VideoFrame: null,
  // Derived from the file's bytes; the file's own events cover it.
  FileVisualIndex: null,
  SearchIndexFailure: null,
  // What indexing is doing this second, for Settings.
  SearchIndexActivity: null,
  // Short-lived transfer URLs; the request that makes or uses one is audited.
  AgentTransfer: null,
  // Agent sign-in. A registration is recorded by the request that made it,
  // and codes and token pairs are credentials: only their connection is
  // audited, above.
  OAuthClient: null,
  OAuthCode: null,
  AgentToken: null,
}
