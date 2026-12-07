import type { RateLimiterMemory } from 'rate-limiter-flexible'

import { rateLimitAccount, requestLimit } from '@/lib/security/rate-limit'

import { SUGGESTIONS } from './limits'
import { SOURCE_BODY_LIMIT } from './requests'
import { PluginError } from './service'

/** Checks as someone who suggests plugins types, per account. */
export const suggestionChecks = requestLimit(
  'plugin-suggestion-checks',
  SUGGESTIONS.checkPoints
)

/** Send for review, per account. */
export const suggestionSends = requestLimit(
  'plugin-suggestion-sends',
  SUGGESTIONS.sendPoints
)

/**
 * How much of a request body to read from someone who suggests plugins:
 * the largest suggestion, with room for JSON's escapes.
 */
export const SUGGESTION_BODY_LIMIT = Math.min(
  SUGGESTIONS.sourceBytes * 2 + 64 * 1024,
  SOURCE_BODY_LIMIT
)

/**
 * Spends what checking or sending `source` costs from a suggester's
 * budget: a 429 once this minute's is spent, otherwise null. A source
 * past `SUGGESTIONS.sourceBytes` is refused before anything reads it.
 */
export async function spendOnSuggestion(
  userId: string,
  limiter: RateLimiterMemory,
  source: string
): Promise<Response | null> {
  const bytes = Buffer.byteLength(source)
  if (bytes > SUGGESTIONS.sourceBytes)
    throw new PluginError(
      `A suggestion can be up to ${SUGGESTIONS.sourceBytes / 1024} KB.`,
      413
    )
  const points = Math.max(1, Math.ceil(bytes / SUGGESTIONS.pointBytes))
  return rateLimitAccount(userId, limiter, points)
}
