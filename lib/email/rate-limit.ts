import { HttpError } from '@/lib/http/errors'
import { clientNetwork } from '@/lib/security/client-ip'
import { consumeLimit } from '@/lib/security/database-limit'

import { RESEND_SECONDS } from './eligibility'

const REQUESTER_PER_HOUR = 20
const ADDRESS_PER_HOUR = 5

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
export async function limitEmailRequest(req: Request, address?: string) {
  const ip = clientNetwork(req.headers) ?? 'unknown'
  await limitEmailRequestBy(`ip:${ip}`, address)
}

/**
 * The same limits keyed by another requester, such as `account:<id>` for a
 * caller with no client address of its own. The requester gets the per-IP
 * hourly limit; the recipient limits are shared with every other caller.
 */
export async function limitEmailRequestBy(requester: string, address?: string) {
  await consumeEmailLimit(`email:${requester}`, REQUESTER_PER_HOUR, 3600)
  if (address) {
    const normalized = address.trim().toLowerCase()
    await consumeEmailLimit(
      `email:address:${normalized}`,
      ADDRESS_PER_HOUR,
      3600
    )
    await consumeEmailLimit(`email:cooldown:${normalized}`, 1, RESEND_SECONDS)
  }
}
