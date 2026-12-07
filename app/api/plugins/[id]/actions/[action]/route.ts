import { NextResponse } from 'next/server'

import { z } from 'zod'

import { requestOrigin } from '@/lib/embeds/origin'
import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { runPluginAction } from '@/lib/plugins/actions'
import { ACTIONS } from '@/lib/plugins/limits'
import { rateLimitAccount, requestLimit } from '@/lib/security/rate-limit'

type Context = { params: Promise<{ id: string; action: string }> }

const api = routes('/api/plugins/[id]/actions/[action]', {
  failure: { message: 'Failed to run the action' },
})

const bodySchema = z.strictObject({ fileId: z.string().min(1).max(64) })

const actionLimiter = requestLimit('plugin-actions', ACTIONS.perMinute)

/**
 * Runs a plugin's action on one of your own files and answers what it
 * handed back: `{ copy }`, `{ toast }`, or `{}`. Any signed-in person can,
 * on their own files only. 429 when no slot is free or the person has run
 * too many this minute; 422 when the action failed.
 */
export const POST = api(async (request, { params }: Context) => {
  const { user } = await requireSession(request)
  const limited = await rateLimitAccount(user.id, actionLimiter)
  if (limited) return limited
  const [{ id, action }, { fileId }] = await Promise.all([
    params,
    readJson(request, bodySchema),
  ])
  const { result } = await runPluginAction({
    userId: user.id,
    pluginId: id,
    action,
    fileId,
    origin: requestOrigin(request.headers),
  })
  return NextResponse.json(result ?? {})
})
