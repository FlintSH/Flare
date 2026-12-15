'use client'

import { useRef, useState } from 'react'

import { ChevronDown } from 'lucide-react'

import { UploadToken } from '@/components/profile/tools/upload-token'
import { IntentLink } from '@/components/shared/intent-link'
import { Card, CardContent } from '@/components/ui/card'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'
import { useUploadProfiles } from '@/components/upload-profiles/profile-picker'
import { useUploadAbilities } from '@/components/upload/use-upload-options'

import { UPLOADER_CLIENT_IDS } from '@/lib/uploads/uploader-clients'

import { useFolders } from '@/hooks/use-folders'
import { useNewIntent } from '@/hooks/use-new-intent'
import { useTags } from '@/hooks/use-tags'

import { ActionCardHeader, AddTrigger } from './action-card-header'
import { useRun } from './commands'
import { AgentRow } from './connected-agents'
import { listConnections, uploadsWith } from './connection-model'
import { NewConnectionDialog, type NewKind } from './new-connection-dialog'
import { TokenRow } from './token-row'
import type { ConnectionsEnv, Snapshot } from './types'

/** Where an administrator turns the MCP server on. */
const AGENTS_SETTING = '/dashboard/settings?section=access#mcp-server'

/**
 * Everything that uploads or acts for the account, in one list: screenshot
 * tools, API tokens and the agents that signed in. One button starts a new
 * one of any kind; a row opens its connection for editing.
 */
export function ConnectionsCard({
  data,
  env,
}: {
  /** The account's integrations; undefined until they load. */
  data?: Snapshot
  env: ConnectionsEnv
}) {
  const [start, setStart] = useState<NewKind | null>(null)
  const addButton = useRef<HTMLButtonElement>(null)
  const { busy, run } = useRun(env.refresh)
  const abilities = useUploadAbilities()
  const profiles = useUploadProfiles()
  const folders = useFolders()
  const { tags } = useTags()

  // The forms need the lists to have loaded: which profiles exist, and
  // whether agents can connect.
  useNewIntent('token', () => setStart('token'), !!data)
  // Keep the tool named in Find. Generic links still start on the first.
  useNewIntent(
    ['tool', ...UPLOADER_CLIENT_IDS] as const,
    (tool) => {
      if (env.tools) setStart(tool === 'tool' ? UPLOADER_CLIENT_IDS[0] : tool)
    },
    !!data
  )
  // An agent, while agents can connect. Asked for while they cannot, nothing
  // opens, and the request is still used up: it must not open the dialog
  // later, when the server is turned on.
  useNewIntent(
    'agent',
    () => {
      if (env.mcpOn && env.agentUrl) setStart('agent')
    },
    !!data
  )

  const rows = data ? listConnections(data.tokens, data.connections ?? []) : []
  // A deleted row took the focus with it; the card's own button takes it.
  const focusAdd = () => addButton.current?.focus()

  return (
    <NewConnectionDialog
      open={start !== null}
      start={start ?? 'token'}
      onOpenChange={(open) => setStart(open ? 'token' : null)}
      env={env}
    >
      <Card id="connections" className="min-w-0 scroll-mt-28">
        <ActionCardHeader
          title="Connections"
          description="Screenshot tools, scripts and agents that upload or act for you."
        >
          <AddTrigger buttonRef={addButton} disabled={!data}>
            New connection
          </AddTrigger>
        </ActionCardHeader>
        <CardContent className="space-y-5">
          {!data && (
            <p role="status" className="text-sm text-muted-foreground">
              Loading connections…
            </p>
          )}
          {data && rows.length === 0 && (
            <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
              No connections yet.
            </p>
          )}
          {data && rows.length > 0 && (
            <ul aria-label="Connections" className="space-y-3">
              {rows.map((row) =>
                row.type === 'agent' ? (
                  <AgentRow
                    key={row.id}
                    connection={row.agent}
                    administration={env.administration}
                    onChanged={() => void env.refresh()}
                    onDisconnected={focusAdd}
                  />
                ) : (
                  <TokenRow
                    key={row.id}
                    token={row.token}
                    state={row.state}
                    env={env}
                    uploads={uploadsWith(row.token, {
                      known: data.profiles,
                      // Null for a role that cannot list its profiles, and
                      // undefined while the list is on its way.
                      profiles: abilities.chooseProfile
                        ? (profiles.data ?? undefined)
                        : null,
                      base: env.uploadBase,
                      folders:
                        folders.loading || folders.error
                          ? null
                          : folders.folders,
                      tags,
                      canShare: abilities.share,
                    })}
                    busy={busy}
                    run={run}
                    onDeleted={focusAdd}
                  />
                )
              )}
            </ul>
          )}
          {data?.mcp && !data.mcp.enabled && (
            <p className="text-pretty text-sm text-muted-foreground">
              AI agents are off on this instance.
              {env.can('settings.security') && (
                <>
                  {' '}
                  <IntentLink
                    href={AGENTS_SETTING}
                    data-flare-control=""
                    // Negative vertical margin keeps the 44px touch target
                    // inline with the sentence without adding space around it.
                    className="inline-flex items-center font-medium text-primary underline underline-offset-4 [@media(pointer:coarse)]:-my-3"
                  >
                    Turn them on
                  </IntentLink>
                </>
              )}
            </p>
          )}
          {env.tools && <OlderSetups />}
        </CardContent>
      </Card>
    </NewConnectionDialog>
  )
}

/**
 * The account-wide upload token, which configs and scripts downloaded before
 * each tool had its own connection still upload with. Closed until asked
 * for, and the token is only read once it is opened.
 */
function OlderSetups() {
  return (
    <Collapsible className="rounded-xl border bg-muted/30">
      <CollapsibleTrigger className="group flex w-full items-center justify-between gap-3 rounded-xl p-4 text-left text-sm font-medium focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background">
        Older setups
        <ChevronDown
          className="h-4 w-4 shrink-0 transition-transform group-data-[state=open]:rotate-180"
          aria-hidden="true"
        />
      </CollapsibleTrigger>
      <CollapsibleContent className="px-4 pb-4">
        <UploadToken />
      </CollapsibleContent>
    </Collapsible>
  )
}
