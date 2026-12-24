import { AlertCircle } from 'lucide-react'

import { PermissionGate } from '@/components/roles/permission-gate'
import { Alert, AlertDescription } from '@/components/ui/alert'

import { allows } from '@/lib/permissions/actions'
import type { EffectiveUploadSettings } from '@/lib/uploads/choices'

import { useAccountQuery } from '@/hooks/use-account-query'
import { usePermissions } from '@/hooks/use-permissions'

import { ConnectionsCard } from './connections-card'
import { DeliveryHistory } from './delivery-history'
import type { ConnectionsEnv, Snapshot } from './types'
import { WebhooksCard } from './webhooks-card'

/**
 * Profile › Integrations: the connections that upload or act for the
 * account, its webhooks, and what the webhooks delivered.
 */
export function IntegrationsPanel({
  active = true,
  uploadBase,
}: {
  /** False while the panel's section is hidden; it then stops polling. */
  active?: boolean
  /**
   * What an upload that picks nothing gets. Only a role that cannot list
   * its upload profiles needs it, to say what a connection's uploads get.
   */
  uploadBase?: EffectiveUploadSettings
}) {
  const { can, user } = usePermissions()
  // Delivery statuses change on their own, so a visible panel polls.
  const snapshot = useAccountQuery<Snapshot>(
    'integrations',
    '/api/integrations',
    {
      enabled: active,
      refetchInterval: 5000,
      retry: false,
      fallback: 'Couldn’t load integrations. Try again.',
    }
  )
  const data = snapshot.data
  const error = snapshot.error?.message
  const mcpOn = data?.mcp?.enabled ?? false
  const env: ConnectionsEnv = {
    can,
    mcpOn,
    administration: mcpOn && (data?.mcp?.administration ?? false),
    agentUrl:
      mcpOn && data?.mcp
        ? (data.mcp.url ?? `${window.location.origin}/api/mcp`)
        : null,
    tools: allows(user, 'uploaderTools'),
    profiles: data?.profiles ?? [],
    // A role that lists its profiles gets what a chosen profile inherits
    // from that list instead.
    uploadBase: can('uploadProfiles.manage') ? undefined : uploadBase,
    refresh: snapshot.refetch,
  }

  return (
    <div className="min-w-0 space-y-6">
      {error && (
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription>{error}</AlertDescription>
        </Alert>
      )}
      <PermissionGate permission="tokens.manage">
        <ConnectionsCard data={data} env={env} />
      </PermissionGate>
      <PermissionGate permission="webhooks.manage">
        <WebhooksCard data={data} refresh={snapshot.refetch} />
        <DeliveryHistory data={data} refresh={snapshot.refetch} />
      </PermissionGate>
    </div>
  )
}
