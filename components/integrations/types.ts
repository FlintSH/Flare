// What `/api/integrations` answers and takes, as the panel's parts share it.
import type { Permission } from '@/lib/permissions/catalog'
import type {
  EffectiveUploadSettings,
  UploadSettingsOptions,
} from '@/lib/uploads/choices'
import type { UploaderFile } from '@/lib/uploads/uploader-clients/server'

import type { Refresh } from './commands'
import type { AgentConnection } from './connected-agents'

/** A named token: an API token, or a screenshot tool's connection. */
export type Token = {
  id: string
  name: string
  scopes: string[]
  /** The upload profile its uploads start from, if any. */
  profileId: string | null
  /** Upload settings of its own, over the profile's. */
  uploadOptions: UploadSettingsOptions | null
  /** The screenshot tool it was made for; null for a plain API token. */
  tool: string | null
  expiresAt: string | null
  revokedAt: string | null
  lastUsedAt: string | null
  createdAt: string
}

export type Hook = { id: string; name: string; url: string; enabled: boolean }

export type Delivery = {
  id: string
  eventId: string
  webhookId: string
  status: string
  attempts: number
  lastError: string | null
  createdAt: string
  availableAt: string
}

export type Snapshot = {
  tokens: Token[]
  webhooks: Hook[]
  deliveries: Delivery[]
  profiles: { id: string; name: string }[]
  /**
   * Whether the MCP server is on, where agents connect (null for the
   * address this page was opened at) and whether administration through MCP
   * is on. Sent to accounts that manage tokens.
   */
  mcp?: { enabled: boolean; url: string | null; administration: boolean }
  /** The agents that signed in through the browser. Sent with `mcp`. */
  connections?: AgentConnection[]
}

/** A screenshot tool's file, as `connect-tool` and `rotate-token` answer it. */
export type ToolDownload = UploaderFile

/** What the Connections card's rows and dialogs need to know about the account. */
export type ConnectionsEnv = {
  can: (permission: Permission) => boolean
  /** Whether the MCP server is on. */
  mcpOn: boolean
  /** Whether administration through MCP is on. */
  administration: boolean
  /** Where agents connect, while the server is on. */
  agentUrl: string | null
  /** Whether the role may connect a screenshot tool. */
  tools: boolean
  /** The account's upload profiles, from the same answer as its tokens. */
  profiles: Snapshot['profiles']
  /** What uploads start from, for a role that cannot list upload profiles. */
  uploadBase?: EffectiveUploadSettings
  /** Reads the lists again after a change. */
  refresh: Refresh
}
