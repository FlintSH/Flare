'use client'

import { type FormEvent, type ReactNode, useState } from 'react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import {
  formDialogBodyClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import { Button } from '@/components/ui/button'
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
  DialogTrigger,
} from '@/components/ui/dialog'

import { isAdminScope } from '@/lib/integrations/bearer-routes'
import {
  destinationLabel,
  returnDestination,
  shownClientName,
} from '@/lib/mcp/clients'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'

import { sendCommand, whileBusy } from './commands'
import { FormError } from './connection-fields'
import { permissionSummary } from './connection-model'
import { RowButton, RowText, rowClassName } from './row-parts'
import { offeredScopes } from './scope-catalog'
import { AgentScopes, useAgentScopes } from './scope-picker'
import { type DialogState, SecretDialog, useCloseGuard } from './secret-dialog'
import { adminConnectionEnd, shortDate } from './shared'

/** An agent that signed in through the browser, as the integrations query lists it. */
export type AgentConnection = {
  id: string
  /** The name the client gave itself. It is shown as text and trusted for nothing. */
  clientName: string
  /** The redirect address its sign-in returned to. */
  returnsTo: string
  scopes: string[]
  createdAt: string
  lastUsedAt: string | null
}

const SAVE_FAILED = 'Couldn’t save the permissions. Try again.'
const DISCONNECT_FAILED = 'Couldn’t disconnect the agent. Try again.'

/**
 * When a connection that holds an administration scope ends: 30 days after
 * it was authorized, as `connectionExpired` decides it. Null for any other.
 */
const connectionEnds = (connection: AgentConnection): string | null =>
  connection.scopes.some(isAdminScope)
    ? adminConnectionEnd(connection.createdAt, 'list')
    : null

/**
 * An agent that signed in to this account, as a row of the Connections list:
 * where it runs, what it may do and when it was last used. The row opens its
 * permissions, where it can also be disconnected. Agents that use a token are
 * token rows instead.
 */
export function AgentRow({
  connection,
  administration,
  disabled,
  onChanged,
  onDisconnected,
}: {
  connection: AgentConnection
  /** Whether administration through MCP is on. */
  administration: boolean
  disabled?: boolean
  /** The connection changed or went; the list should load again. */
  onChanged: () => void
  /** The connection is gone, and its row with it. */
  onDisconnected: () => void
}) {
  const { can } = usePermissions()
  const destination = returnDestination(connection.returnsTo)
  // Like a token's: only what the role can still use.
  const available = new Set<string>(
    offeredScopes(can, true, administration).map(({ scope }) => scope)
  )
  const permissions = permissionSummary(connection.scopes, (scope) =>
    available.has(scope)
  )
  const ends = connectionEnds(connection)
  return (
    <li className={rowClassName}>
      <EditPermissionsDialog
        connection={connection}
        administration={administration}
        onChanged={onChanged}
        onDisconnected={onDisconnected}
      >
        <DialogTrigger asChild>
          <RowButton disabled={disabled}>
            <RowText
              name={shownClientName(connection.clientName)}
              meta={[
                { key: 'kind', text: 'Agent' },
                ...(destination
                  ? [
                      {
                        key: 'where',
                        text: destinationLabel(destination, false),
                      },
                    ]
                  : []),
                ...(permissions ? [{ key: 'may', text: permissions }] : []),
                {
                  key: 'use',
                  text: connection.lastUsedAt
                    ? `Used ${shortDate(connection.lastUsedAt)}`
                    : 'Not used yet',
                },
                ...(ends ? [{ key: 'ends', text: `Ends ${ends}` }] : []),
              ]}
            />
          </RowButton>
        </DialogTrigger>
      </EditPermissionsDialog>
    </li>
  )
}

/**
 * One agent's permissions, opened from its row. `children` holds the
 * `DialogTrigger`, so focus returns to the row when the dialog closes. Once
 * the agent is disconnected the row is gone, and `onDisconnected` takes the
 * focus instead.
 */
function EditPermissionsDialog({
  connection,
  administration,
  onChanged,
  onDisconnected,
  children,
}: {
  connection: AgentConnection
  administration: boolean
  onChanged: () => void
  onDisconnected: () => void
  children: ReactNode
}) {
  const [open, setOpen] = useState(false)
  return (
    <SecretDialog open={open} onOpenChange={setOpen} trigger={children}>
      {/* Mounted with the dialog, so every opening starts from what the
          agent holds now. */}
      {(dialog) => (
        <EditPermissions
          connection={connection}
          administration={administration}
          dialog={dialog}
          onChanged={onChanged}
          onDisconnected={onDisconnected}
        />
      )}
    </SecretDialog>
  )
}

function EditPermissions({
  connection,
  administration,
  dialog,
  onChanged,
  onDisconnected,
}: {
  connection: AgentConnection
  administration: boolean
  dialog: DialogState
  onChanged: () => void
  onDisconnected: () => void
}) {
  const { busy } = dialog
  const { can } = usePermissions()
  const { toast } = useToast()
  const name = shownClientName(connection.clientName)
  const available = offeredScopes(can, true, administration).map(
    ({ scope }) => scope
  )
  const picker = useAgentScopes(available, { held: connection.scopes })
  // An administration scope is granted only at sign-in, which starts its
  // 30 days, so one the connection lacks can be seen here but not added.
  const held = new Set(connection.scopes)
  const locked = available.filter(
    (scope) => isAdminScope(scope) && !held.has(scope)
  )
  const [error, setError] = useState('')
  useCloseGuard(dialog, { unsaved: picker.picked })

  /** Runs one command, showing a refusal above the dialog's buttons. */
  async function attempt(
    command: Record<string, unknown>,
    fallback: string,
    done: () => void
  ) {
    setError('')
    setError(
      await whileBusy(
        dialog,
        async () => {
          await sendCommand(command, fallback)
          done()
        },
        fallback
      )
    )
  }

  function save(event: FormEvent<HTMLFormElement>) {
    event.preventDefault()
    void attempt(
      { action: 'update-agent', id: connection.id, scopes: picker.scopes },
      SAVE_FAILED,
      () => {
        toast({ title: 'Permissions saved' })
        dialog.close()
        onChanged()
      }
    )
  }

  function disconnect() {
    void attempt(
      { action: 'disconnect-agent', id: connection.id },
      DISCONNECT_FAILED,
      () => {
        toast({ title: 'Agent disconnected' })
        dialog.closeTo(onDisconnected)
        onChanged()
      }
    )
  }

  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>Edit permissions</DialogTitle>
        <DialogDescription className="break-words">
          What {name} may do with your account.
        </DialogDescription>
      </DialogHeader>
      <form onSubmit={save} className="flex min-h-0 flex-1 flex-col">
        <div ref={scrollFadeRef} className={formDialogBodyClassName}>
          <AgentScopes
            picker={picker}
            credential="connection"
            locked={locked}
            disabled={busy}
          />
          <p className="text-pretty text-xs text-muted-foreground">
            Removed permissions take effect on the next call. New ones appear
            when the client reloads its tools.
          </p>
          <FormError error={error} />
        </div>
        <DialogFooter
          className={cn(formDialogFooterClassName, 'sm:justify-between')}
        >
          <ConfirmDialog
            trigger={
              <Button
                type="button"
                variant="ghost"
                className="text-destructive hover:bg-danger/10 hover:text-destructive"
                disabled={busy}
              >
                Disconnect
              </Button>
            }
            confirmLabel="Disconnect"
            destructive
            title={`Disconnect ${name}?`}
            description="The agent loses access until it signs in again."
            onConfirm={disconnect}
          />
          <div className="grid grid-cols-2 gap-2 sm:flex">
            <Button
              type="button"
              variant="outline"
              disabled={busy}
              onClick={dialog.close}
            >
              Cancel
            </Button>
            {/* A connection holds at least one permission. */}
            <Button type="submit" disabled={busy || !picker.scopes.length}>
              {busy ? 'Saving…' : 'Save'}
            </Button>
          </div>
        </DialogFooter>
      </form>
    </>
  )
}
