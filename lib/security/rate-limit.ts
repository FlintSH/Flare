import { RateLimiterMemory } from 'rate-limiter-flexible'

import { HttpError } from '@/lib/http/errors'

import { clientNetwork } from './client-ip'

// Per process: they reset on restart, and replicas count separately.
const limiters = new Map<string, RateLimiterMemory>()

/**
 * The limiter called `name`, allowing `points` requests per key every
 * `seconds`. Routes that name the same limit spend one budget.
 */
export function requestLimit(name: string, points: number, seconds = 60) {
  let limiter = limiters.get(name)
  if (!limiter) {
    limiter = new RateLimiterMemory({
      points,
      duration: seconds,
      keyPrefix: name,
    })
    limiters.set(name, limiter)
  }
  return limiter
}

export const authLimiter = requestLimit('auth', 5)
export const setupLimiter = requestLimit('setup', 3)
export const uploadLimiter = requestLimit('upload', 30)
export const generalLimiter = requestLimit('general', 60)

/**
 * The address a per-process limit counts a request under. Requests that
 * carry no usable address all count as one client, the loopback address.
 */
function countedAddress(request: Request) {
  return clientNetwork(request.headers) ?? '127.0.0.1'
}

/**
 * `ip:` and the address a per-process limit counts this request under, for
 * limits that also count accounts under `user:` keys.
 */
export function requesterKey(request: Request) {
  return `ip:${countedAddress(request)}`
}

/** Spends one of `key`'s requests, or refuses with a 429 when none are left. */
export async function spendLimit(limiter: RateLimiterMemory, key: string) {
  try {
    await limiter.consume(key)
  } catch {
    // A window opens with the first request, so after a whole window the full
    // budget is there again.
    throw new HttpError(429, 'Too many requests', {
      headers: { 'Retry-After': String(limiter.duration) },
    })
  }
}

/** Spends one of this client's requests, or refuses with a 429. */
export async function rateLimit(request: Request, limiter: RateLimiterMemory) {
  await spendLimit(limiter, countedAddress(request))
}

/**
 * Find asks as people type, so it has its own budget, counted per account:
 * a fast typist never spends another feature's requests.
 */
export const findLimiter = requestLimit('find', 120)
