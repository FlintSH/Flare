import { accountForSession } from '@/lib/auth/account'
import { getToken } from '@/lib/auth/jwt'
import { requireSession } from '@/lib/http/access'
import { HttpError } from '@/lib/http/errors'
import { mediaType, readBody, readJson } from '@/lib/http/request'
import { rawJsonResponse } from '@/lib/http/response'
import { routes } from '@/lib/http/route'
import { FIND_MAXIMUM, FIND_MINIMUM } from '@/lib/search/contract'
import {
  findOwnContentJson,
  findOwnContentJsonWithSignIn,
} from '@/lib/search/service'
import { findLimiter, spendLimit } from '@/lib/security/rate-limit'
import { isSameOriginRequest } from '@/lib/security/request-origin'

const api = routes('/api/search', {
  failure: { message: 'Search failed. Try again.' },
  audit: { skipSuccess: true },
})

const INVALID_FIND_MESSAGE = `Search for ${FIND_MINIMUM} to ${FIND_MAXIMUM} characters.`

function parseFindQuery(body: unknown): string {
  if (typeof body !== 'object' || body === null || Array.isArray(body)) {
    throw new HttpError(400, INVALID_FIND_MESSAGE)
  }
  const record = body as Record<string, unknown>
  let keys = 0
  for (const key in record) {
    if (key !== 'q') throw new HttpError(400, INVALID_FIND_MESSAGE)
    keys++
  }
  if (keys !== 1 || typeof record.q !== 'string') {
    throw new HttpError(400, INVALID_FIND_MESSAGE)
  }
  const q = record.q.trim()
  if (q.length < FIND_MINIMUM || q.length > FIND_MAXIMUM) {
    throw new HttpError(400, INVALID_FIND_MESSAGE)
  }
  return q
}

/**
 * Find: the signed-in account's own files, links and folders matching a few
 * typed words. The words travel in the body, so they stay out of request
 * logs. Browser sessions only; tokens use the list routes.
 */
export const POST = api(async (request) => {
  if (
    request.headers.get('cookie') &&
    mediaType(request) === 'application/json' &&
    isSameOriginRequest(request)
  ) {
    const token = await getToken(request)
    if (token?.id && token.sessionId) {
      let bodyError: unknown
      let parsedBody: unknown
      let parsedQuery: string | null = null
      try {
        const text = (await readBody(request, 1024)).toString('utf8')
        try {
          parsedBody = JSON.parse(text)
        } catch {
          throw new HttpError(400, 'Invalid JSON.')
        }
        parsedQuery = parseFindQuery(parsedBody)
      } catch (error) {
        bodyError = error
      }
      if (parsedQuery !== null) {
        const fast = await findOwnContentJsonWithSignIn(
          token,
          parsedQuery,
          async (session) => {
            await spendLimit(findLimiter, `user:${session.user.id}`)
          }
        )
        if (fast !== null) return rawJsonResponse(fast)
      }
      const { session, user } = await requireSession(request)
      await spendLimit(findLimiter, `user:${user.id}`)
      if (bodyError !== undefined) throw bodyError
      return rawJsonResponse(
        await findOwnContentJson(
          user,
          parsedQuery!,
          accountForSession(session)?.urlId
        )
      )
    }
  }
  const { session, user } = await requireSession(request)
  await spendLimit(findLimiter, `user:${user.id}`)
  const q = parseFindQuery(await readJson(request, { limit: 1024 }))
  return rawJsonResponse(
    await findOwnContentJson(user, q, accountForSession(session)?.urlId)
  )
})
