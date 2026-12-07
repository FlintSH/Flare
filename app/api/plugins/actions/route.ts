import { NextResponse } from 'next/server'

import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { menuActions } from '@/lib/plugins/actions'

const api = routes('/api/plugins/actions', {
  failure: { message: 'Failed to load plugin actions' },
})

/**
 * The plugin actions the person's file menus offer: each plugin that is on
 * for everyone, or that they turned on, and whose actions aren't paused, in
 * run order. A menu shows an action only on their own files that match its
 * `for`.
 */
export const GET = api(async (request) => {
  const session = await requireSession(request)
  return NextResponse.json({ actions: await menuActions(session.user.id) })
})
