import { HttpError } from '@/lib/http/errors'
import { clientNetwork } from '@/lib/security/client-ip'
import { consumeLimit } from '@/lib/security/database-limit'

import type { EmailConfig } from './schema'

async function consumeEmailLimit(key: string, limit: number, seconds: number) {
  const { allowed, resetsIn } = await consumeLimit(
    'EmailRateLimit',
    key,
    limit,
    seconds
  )
  if (!allowed)
    throw new HttpError(
      429,
      'Too many email requests. Please try again later.',
      { headers: { 'Retry-After': String(resetsIn) } }
    )
}

/** Counts an email request by its client address, then by `address` when it sends to one. */
export async function limitEmailRequest(
  req: Request,
  config: EmailConfig,
  address?: string
) {
  const ip = clientNetwork(req.headers) ?? 'unknown'
  await limitEmailRequestBy(`ip:${ip}`, config, address)
}

/**
 * The same limits keyed by another requester, such as `account:<id>` for a
 * caller with no client address of its own. The requester gets the per-IP
 * hourly limit; the recipient limits are shared with every other caller.
 */
export async function limitEmailRequestBy(
  requester: string,
  config: EmailConfig,
  address?: string
) {
  await consumeEmailLimit(`email:${requester}`, config.limits.ipPerHour, 3600)
  if (address) {
    const normalized = address.trim().toLowerCase()
    await consumeEmailLimit(
      `email:address:${normalized}`,
      config.limits.addressPerHour,
      3600
    )
    await consumeEmailLimit(
      `email:cooldown:${normalized}`,
      1,
      config.limits.resendSeconds
    )
  }
}
