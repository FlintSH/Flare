'use client'

import { Card, CardContent } from '@/components/ui/card'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { ActionCardHeader, AddTrigger } from './action-card-header'
import { ConnectAgentDialog } from './connect-agent-dialog'
import { type AgentConnection, ConnectedAgents } from './connected-agents'
import { CopyButton } from './copy-button'

/**
 * Where agents connect, the way to connect one, and the agents that signed
 * in. Shown while the MCP server is on, to accounts that manage tokens. An
 * agent connected with a token is a token in the API tokens list.
 */
export function AgentsCard({
  url,
  connections,
  administration,
  disabled,
  onConnected,
  onDisconnect,
  onSaved,
}: {
  /** The MCP endpoint clients connect to. */
  url: string
  /** The agents that signed in through the browser. */
  connections: readonly AgentConnection[]
  /** Whether administration through MCP is on. */
  administration: boolean
  disabled?: boolean
  /** A token was created for an agent. */
  onConnected: () => void
  onDisconnect: (connection: AgentConnection) => void
  /** A connection's permissions changed. */
  onSaved: () => void
}) {
  return (
    <ConnectAgentDialog
      url={url}
      administration={administration}
      onCreated={onConnected}
    >
      <Card id="agents" className="min-w-0 scroll-mt-28">
        <ActionCardHeader
          title="Agents"
          description="Let an AI agent such as Claude Code, Cursor or Codex work with your files."
        >
          <AddTrigger disabled={disabled}>Connect an agent</AddTrigger>
        </ActionCardHeader>
        <CardContent className="space-y-5">
          <div className="space-y-2">
            <Label htmlFor="agents-server-url">Server URL</Label>
            <div className="flex max-w-xl flex-col gap-2 sm:flex-row">
              <Input
                id="agents-server-url"
                readOnly
                value={url}
                onFocus={(event) => event.currentTarget.select()}
                className="font-mono text-xs"
              />
              <CopyButton
                value={url}
                name="server URL"
                label="Copy URL"
                className="shrink-0"
              />
            </div>
            <p className="text-pretty text-xs text-muted-foreground">
              Agents that connect with a token are listed under API tokens.
            </p>
          </div>
          <ConnectedAgents
            connections={connections}
            administration={administration}
            disabled={disabled}
            onDisconnect={onDisconnect}
            onSaved={onSaved}
          />
        </CardContent>
      </Card>
    </ConnectAgentDialog>
  )
}
