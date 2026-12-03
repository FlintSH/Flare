import { requireSession } from '@/lib/http/access'
import { HttpError } from '@/lib/http/errors'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'
import {
  collectWrapped,
  knownTimeZone,
  wrappedYears,
} from '@/lib/wrapped/collect'
import { defaultYear } from '@/lib/wrapped/insights'

export const dynamic = 'force-dynamic'

const api = routes('/api/profile/wrapped', {
  failure: { message: 'Your year could not be put together.' },
  logger: loggers.users,
})

/**
 * The signed-in account's Flare Wrapped for one calendar year, counted in the
 * browser's time zone. Without `year`, the year Wrapped opens on.
 */
export const GET = api(async (request) => {
  const { session } = await requireSession(request)
  const params = new URL(request.url).searchParams
  const zone = params.get('timeZone') || 'UTC'
  if (zone.length > 64 || !(await knownTimeZone(zone)))
    throw new HttpError(400, 'Choose a time zone such as Europe/London.')
  const { years, today } = await wrappedYears(session.user.id, zone)
  const asked = params.get('year')
  const year = asked === null ? defaultYear(today, years) : Number(asked)
  if (!years.includes(year))
    throw new HttpError(
      400,
      `Choose a year from ${years.at(-1)} to ${years[0]}.`
    )
  return { data: await collectWrapped(session.user.id, year, zone) }
})
