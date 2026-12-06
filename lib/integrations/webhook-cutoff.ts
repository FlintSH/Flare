import type { Prisma } from '@prisma/client'

/** Why a delivery was cancelled when Webhooks was turned off; shown in delivery history. */
export const WEBHOOKS_TURNED_OFF = 'Cancelled: webhooks turned off'

/**
 * Cancels every delivery not yet sent, for turning Webhooks off. A delivery
 * a worker holds loses its lease, so the worker's check just before sending
 * finds it gone. Run with the settings lock held.
 */
export async function cancelUnsentDeliveries(
  tx: Pick<Prisma.TransactionClient, 'webhookDelivery'>
): Promise<void> {
  await tx.webhookDelivery.updateMany({
    where: { status: { in: ['pending', 'processing'] } },
    data: {
      status: 'cancelled',
      lastError: WEBHOOKS_TURNED_OFF,
      leaseId: null,
      leaseUntil: null,
    },
  })
}
