import { MetaLine } from '@/components/shared/meta-line'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

import { ActionCardHeader } from './action-card-header'
import { type Refresh, type Run, useRun } from './commands'
import { shortDateTime } from './shared'
import type { Delivery, Snapshot } from './types'

const deliveryTone = (status: string) =>
  status === 'failed'
    ? 'danger'
    : status === 'delivered'
      ? 'success'
      : 'neutral'

/**
 * Sends a failed delivery again. Not offered while its webhook is paused:
 * a paused webhook sends nothing, so the retry would be refused.
 */
function RetryButton({
  delivery,
  paused,
  busy,
  run,
}: {
  delivery: Delivery
  paused: boolean
  busy: boolean
  run: Run
}) {
  if (delivery.status !== 'failed' || paused) return null
  return (
    <Button
      size="sm"
      variant="outline"
      className="mt-3"
      disabled={busy}
      onClick={() =>
        void run(
          { action: 'retry-delivery', id: delivery.id },
          'Delivery queued for retry'
        )
      }
    >
      Retry
    </Button>
  )
}

/** The latest webhook deliveries, with a retry for each one that failed. */
export function DeliveryHistory({
  data,
  refresh,
}: {
  /** Undefined until it loads. */
  data?: Snapshot
  refresh: Refresh
}) {
  const { busy, run } = useRun(refresh)
  return (
    <Card className="min-w-0">
      <ActionCardHeader
        title="Delivery history"
        description="Up to 50 deliveries, newest first."
      />
      <CardContent>
        {!data && (
          <p role="status" className="text-sm text-muted-foreground">
            Loading deliveries…
          </p>
        )}
        {data?.deliveries.length === 0 && (
          <p className="rounded-xl border border-dashed p-6 text-center text-sm text-muted-foreground">
            {data.webhooks.length === 0
              ? 'Create a webhook to start receiving events.'
              : data.webhooks.some((hook) => hook.enabled)
                ? 'Send a test or upload a file to see deliveries here.'
                : 'Enable a webhook to resume deliveries.'}
          </p>
        )}
        {!!data?.deliveries.length && (
          <DeliveryList data={data} busy={busy} run={run} />
        )}
      </CardContent>
    </Card>
  )
}

function DeliveryList({
  data,
  busy,
  run,
}: {
  data: Snapshot
  busy: boolean
  run: Run
}) {
  const hooks = new Map(data.webhooks.map((hook) => [hook.id, hook]))
  const hookName = (delivery: Delivery) =>
    hooks.get(delivery.webhookId)?.name || 'Webhook'
  const paused = (delivery: Delivery) =>
    hooks.get(delivery.webhookId)?.enabled === false
  const eventName = (delivery: Delivery) =>
    delivery.eventId.startsWith('test:') ? 'Test event' : 'File ready'
  return (
    <ul className="divide-y rounded-xl border" aria-label="Deliveries">
      {data.deliveries.map((delivery) => (
        <li key={delivery.id} className="p-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 break-words text-sm font-semibold">
              {hookName(delivery)}
            </p>
            <Badge
              variant={deliveryTone(delivery.status)}
              className="capitalize"
            >
              {delivery.status}
            </Badge>
          </div>
          <MetaLine
            className="mt-1 text-xs text-muted-foreground"
            items={[
              { key: 'event', text: eventName(delivery) },
              {
                key: 'attempts',
                text: `${delivery.attempts} / 5 attempts`,
              },
            ]}
          />
          {delivery.lastError && (
            <p className="mt-1 break-words text-pretty text-xs text-destructive">
              {delivery.lastError}
            </p>
          )}
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
            {shortDateTime(delivery.createdAt)}
          </p>
          <RetryButton
            delivery={delivery}
            paused={paused(delivery)}
            busy={busy}
            run={run}
          />
        </li>
      ))}
    </ul>
  )
}
