import { z } from 'zod'

import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { loggers } from '@/lib/logger'
import { requireExportOwner } from '@/lib/users/export-access'
import {
  discardExport,
  findPreparedExport,
  startExport,
} from '@/lib/users/export-jobs'

export const dynamic = 'force-dynamic'

const api = routes('/api/profile/export/prepared', {
  failure: { message: 'Internal server error' },
  logger: loggers.users,
})

/** The account's export: being prepared, ready, failed, or null for none. */
export const GET = api(
  async (request) => {
    const user = await requireExportOwner(request)
    return { export: await findPreparedExport(user.id) }
  },
  // The export page asks every second while it waits.
  { audit: { skipSuccess: true } }
)

const startBody = z.object({
  /** The export the page showed, which this one replaces, or null. */
  replaces: z.string().max(64).nullable(),
})

/**
 * Starts preparing an export: `202` with it, or `200` with the account's
 * export as it is when one is already being prepared or isn't the one
 * `replaces` names.
 */
export const POST = api(async (request) => {
  const user = await requireExportOwner(request)
  const { replaces } = await readJson(request, startBody)
  const result = await startExport(user.id, replaces)
  return Response.json(
    { export: result.export },
    {
      status: result.started ? 202 : 200,
      headers: { 'Cache-Control': 'private, no-store' },
    }
  )
})

/**
 * Cancels export `?id=` if it is being prepared, or deletes it, and answers
 * with the account's export afterwards: null, or a newer one left alone.
 */
export const DELETE = api(async (request) => {
  const user = await requireExportOwner(request)
  const id = new URL(request.url).searchParams.get('id')
  return { export: await discardExport(user.id, id) }
})
