import { MetaLine } from '@/components/shared/meta-line'
import { Badge } from '@/components/ui/badge'
import { Button } from '@/components/ui/button'
import { Card, CardContent } from '@/components/ui/card'

import { shortDateTime } from '@/lib/utils'

import { ActionCardHeader } from './action-card-header'
import { type Refresh, useRun } from './commands'
import type { Snapshot } from './types'

const deliveryTone = (status: string) =>
  status === 'failed'
    ? 'danger'
    : status === 'delivered'
      ? 'success'
      : 'neutral'

/** The latest webhook deliveries, with a retry for each one that failed. */
export function DeliveryHistory({
  data,
  refresh,
}: {
  data?: Snapshot
  refresh: Refresh
}) {
  const { busy, run } = useRun(refresh)

  function rows({ webhooks, deliveries }: Snapshot) {
    const hooks = new Map(webhooks.map((hook) => [hook.id, hook]))
    return deliveries.map((delivery) => {
      const { id, status, attempts, lastError, createdAt } = delivery
      const hook = hooks.get(delivery.webhookId)
      const event = delivery.eventId.startsWith('test:')
        ? 'Test event'
        : 'File ready'
      // A paused webhook sends nothing, so the retry would be refused.
      const canRetry = status === 'failed' && hook?.enabled !== false
      return (
        <li key={id} className="p-4">
          <div className="flex flex-wrap items-center gap-x-2 gap-y-1">
            <p className="min-w-0 break-words text-sm font-semibold">
              {hook?.name || 'Webhook'}
            </p>
            <Badge variant={deliveryTone(status)} className="capitalize">
              {status}
            </Badge>
          </div>
          <MetaLine
            className="mt-1 text-xs text-muted-foreground"
            items={[
              { key: 'event', text: event },
              { key: 'attempts', text: `${attempts} / 5 attempts` },
            ]}
          />
          {lastError && (
            <p className="mt-1 break-words text-pretty text-xs text-destructive">
              {lastError}
            </p>
          )}
          <p className="mt-1 text-xs tabular-nums text-muted-foreground">
            {shortDateTime(createdAt)}
          </p>
          {canRetry && (
            <Button
              size="sm"
              variant="outline"
              className="mt-3"
              disabled={busy}
              onClick={() =>
                void run(
                  { action: 'retry-delivery', id },
                  'Delivery queued for retry'
                )
              }
            >
              Retry
            </Button>
          )}
        </li>
      )
    })
  }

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
          <ul className="divide-y rounded-xl border" aria-label="Deliveries">
            {rows(data)}
          </ul>
        )}
      </CardContent>
    </Card>
  )
}
