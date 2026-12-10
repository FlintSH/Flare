'use client'

import { useRef } from 'react'

import { AlertTriangle } from 'lucide-react'

import { toolName } from '@/components/profile/tools/tool-catalog'
import type { MetaItem } from '@/components/shared/meta-line'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { DialogTrigger } from '@/components/ui/dialog'

import { DEFAULT_PROFILE_NAME } from '@/lib/client/upload-settings'
import { MCP_SCOPE } from '@/lib/integrations/bearer-routes'
import { scopeAvailable } from '@/lib/mcp/catalog'
import { cn } from '@/lib/utils'

import type { Run } from './commands'
import {
  type TokenState,
  permissionSummary,
  tokenTool,
  type uploadsWith,
} from './connection-model'
import { EditConnectionDialog } from './edit-connection-dialog'
import { RowButton, RowText, rowClassName } from './row-parts'
import { shortDate } from './shared'
import type { ConnectionsEnv, Token } from './types'

/** What a token is, in a word or two, for its row. */
function tokenKind(token: Token, env: ConnectionsEnv) {
  if (token.tool !== null) return toolName(tokenTool(token))
  return token.scopes.includes(MCP_SCOPE) &&
    scopeAvailable(MCP_SCOPE, env.can, env.mcpOn, env.administration)
    ? 'Agent token'
    : 'API token'
}

/**
 * A row's second line: what the token is, what it may do, when it was last
 * used and when the token itself expires.
 */
function tokenMeta(
  token: Token,
  state: TokenState,
  env: ConnectionsEnv
): MetaItem[] {
  const kind = tokenKind(token, env)
  // A tool's connection only uploads, and the row's last line says how.
  const permissions =
    token.tool === null
      ? permissionSummary(
          token.scopes,
          (scope) =>
            // Agent access says what kind of token it is.
            scope !== MCP_SCOPE &&
            scopeAvailable(scope, env.can, env.mcpOn, env.administration)
        )
      : null
  const used = token.lastUsedAt
    ? `Used ${shortDate(token.lastUsedAt)}`
    : 'Not used yet'
  return [
    // A tool's connection is named after the tool unless renamed.
    ...(kind !== token.name ? [{ key: 'kind', text: kind }] : []),
    ...(permissions ? [{ key: 'may', text: permissions }] : []),
    ...(state === 'revoked' ? [] : [{ key: 'use', text: used }]),
    // Says what expires: the line under it has the uploads' own expiry.
    ...(state === 'live' && token.expiresAt
      ? [
          {
            key: 'expires',
            text: `Token expires ${shortDate(token.expiresAt)}`,
          },
        ]
      : []),
  ]
}

/**
 * A named token as a row of the Connections list: an API token, an agent's
 * token, or a screenshot tool's connection. The row opens it for editing.
 * One revoked earlier cannot be edited, only deleted.
 */
export function TokenRow({
  token,
  state,
  env,
  uploads,
  busy,
  run,
  onDeleted,
}: {
  token: Token
  state: TokenState
  env: ConnectionsEnv
  /** What its uploads get, as `uploadsWith` says. */
  uploads: ReturnType<typeof uploadsWith>
  /** A row's command is running. */
  busy: boolean
  run: Run
  /** The connection is gone, and its row with it: the focus goes elsewhere. */
  onDeleted: () => void
}) {
  const revoked = state === 'revoked'
  const rowButton = useRef<HTMLButtonElement>(null)
  const text = (
    <RowText
      name={token.name}
      muted={revoked}
      badge={
        state !== 'live' && (
          <Badge variant={revoked ? 'neutral' : 'warning'}>
            {revoked ? 'Revoked' : 'Expired'}
          </Badge>
        )
      }
      meta={tokenMeta(token, state, env)}
      uploads={
        !revoked && uploads && 'summary' in uploads
          ? uploads.summary
          : undefined
      }
    />
  )

  if (revoked)
    return (
      <li className={cn(rowClassName, 'flex items-center gap-3 p-4')}>
        {text}
        <Button
          variant="ghost"
          size="sm"
          className="shrink-0"
          disabled={busy}
          aria-label={`Delete ${token.name}`}
          onClick={() =>
            void run(
              { action: 'delete-token', id: token.id },
              'Connection deleted'
            ).then((deleted) => deleted && onDeleted())
          }
        >
          Delete
        </Button>
      </li>
    )

  return (
    <li className={rowClassName}>
      <EditConnectionDialog token={token} env={env} onDeleted={onDeleted}>
        <DialogTrigger asChild>
          <RowButton ref={rowButton}>{text}</RowButton>
        </DialogTrigger>
      </EditConnectionDialog>
      {uploads && 'problem' in uploads && (
        <div className="flex flex-wrap items-center justify-between gap-x-3 gap-y-2 border-t px-4 py-3">
          <p className="flex min-w-0 items-start gap-1.5 text-xs">
            <AlertTriangle
              className="mt-0.5 h-3 w-3 shrink-0 text-warning"
              aria-hidden="true"
            />
            Its upload profile was deleted, so uploads fail.
          </p>
          <Button
            variant="outline"
            size="sm"
            disabled={busy}
            onClick={() =>
              // Only the profile goes: settings of the token's own stay.
              void run(
                { action: 'update-token', id: token.id, profileId: null },
                `${token.name} uploads with the ${DEFAULT_PROFILE_NAME} now`
              ).then(
                // The fix takes this button away; its row takes the focus.
                (fixed) => fixed && rowButton.current?.focus()
              )
            }
          >
            Use the {DEFAULT_PROFILE_NAME}
          </Button>
        </div>
      )}
    </li>
  )
}
