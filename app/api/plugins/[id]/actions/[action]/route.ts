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

const bodySchema = z.strictObject({
  fileId: z.string().min(1).max(64),
  /** The token of the question the person said yes to. */
  confirmation: z.string().min(1).max(128).optional(),
})

const actionLimiter = requestLimit('plugin-actions', ACTIONS.perMinute)

/**
 * Runs a plugin's action on one of your own files and answers what it
 * handed back: `{ copy }`, `{ toast }`, or `{}`. Any signed-in person can,
 * on their own files only. An action that can send requests first answers
 * `{ confirm }`, the question to ask, and runs when picked again with its
 * `token` as `confirmation`. 429 when no slot is free or the person has
 * run too many this minute; 422 when the action failed; 409 when the
 * plugin, or the file's access during the run, changed since the yes.
 */
export const POST = api(async (request, { params }: Context) => {
  const { user } = await requireSession(request)
  const limited = await rateLimitAccount(user.id, actionLimiter)
  if (limited) return limited
  const [{ id, action }, { fileId, confirmation }] = await Promise.all([
    params,
    readJson(request, bodySchema),
  ])
  const answer = await runPluginAction({
    userId: user.id,
    pluginId: id,
    action,
    fileId,
    origin: requestOrigin(request.headers),
    ...(confirmation && { confirmation }),
  })
  return NextResponse.json(
    'confirm' in answer ? { confirm: answer.confirm } : (answer.result ?? {})
  )
})
