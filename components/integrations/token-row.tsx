import { toolName } from '@/components/profile/tools/tool-catalog'
import type { MetaItem } from '@/components/shared/meta-line'
import { Badge } from '@/components/ui/badge'
import { DialogTrigger } from '@/components/ui/dialog'

import { MCP_SCOPE } from '@/lib/integrations/bearer-routes'
import { scopeAvailable } from '@/lib/mcp/catalog'

import {
  type TokenState,
  permissionSummary,
  tokenTool,
} from './connection-model'
import { EditConnectionDialog } from './edit-connection-dialog'
import { RowButton, RowText, rowClassName } from './row-parts'
import { shortDate } from './shared'
import type { ConnectionsEnv, Token } from './types'

function tokenKind(token: Token, env: ConnectionsEnv) {
  if (token.tool !== null) return toolName(tokenTool(token))
  return token.scopes.includes(MCP_SCOPE) &&
    scopeAvailable(MCP_SCOPE, env.can, env.mcpOn, env.administration)
    ? 'Agent token'
    : 'API token'
}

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
    { key: 'use', text: used },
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

export function TokenRow({
  token,
  state,
  env,
  uploads,
  onDeleted,
}: {
  token: Token
  state: TokenState
  env: ConnectionsEnv
  uploads: string | null
  onDeleted: () => void
}) {
  return (
    <li className={rowClassName}>
      <EditConnectionDialog token={token} env={env} onDeleted={onDeleted}>
        <DialogTrigger asChild>
          <RowButton>
            <RowText
              name={token.name}
              badge={
                state === 'expired' && <Badge variant="warning">Expired</Badge>
              }
              meta={tokenMeta(token, state, env)}
              uploads={uploads}
            />
          </RowButton>
        </DialogTrigger>
      </EditConnectionDialog>
    </li>
  )
}
