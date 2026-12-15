'use client'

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
import { mcpAddress, useOrigin } from './use-origin'
import { WebhooksCard } from './webhooks-card'

/**
 * Profile › Integrations: the connections that upload or act for the
 * account, its webhooks, and what the webhooks delivered.
 */
export function IntegrationsPanel({
  embedded = false,
  active = true,
  uploadBase,
}: {
  embedded?: boolean
  /** False while the panel's section is hidden; it then stops polling. */
  active?: boolean
  /**
   * What an upload that picks nothing gets. Only a role that cannot list
   * its upload profiles needs it, to say what a connection's uploads get.
   */
  uploadBase?: EffectiveUploadSettings
}) {
  const { can, user } = usePermissions()
  const origin = useOrigin()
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
    agentUrl: mcpOn && data?.mcp ? mcpAddress(data.mcp, origin) : null,
    tools: allows(user, 'uploaderTools'),
    profiles: data?.profiles ?? [],
    // A role that lists its profiles gets what a chosen profile inherits
    // from that list instead.
    uploadBase: can('uploadProfiles.manage') ? undefined : uploadBase,
    refresh: snapshot.refetch,
  }

  return (
    <div
      className={
        embedded
          ? 'min-w-0 space-y-6'
          : 'container mx-auto max-w-6xl space-y-6 pb-10'
      }
    >
      {!embedded && <PanelHeading />}
      {error && <ErrorAlert error={error} />}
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

function PanelHeading() {
  return (
    <h1 className="text-balance text-2xl font-semibold tracking-tight sm:text-3xl">
      Integrations
    </h1>
  )
}

function ErrorAlert({ error }: { error: string }) {
  return (
    <Alert variant="destructive">
      <AlertCircle aria-hidden="true" />
      <AlertDescription>{error}</AlertDescription>
    </Alert>
  )
}
