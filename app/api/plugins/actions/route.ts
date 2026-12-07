import { NextResponse } from 'next/server'

import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { menuActions } from '@/lib/plugins/actions'

const api = routes('/api/plugins/actions', {
  failure: { message: 'Failed to load plugin actions' },
})

/**
 * The plugin actions file menus offer, for anyone signed in: each plugin
 * that is on and whose actions aren't paused, in run order. A menu shows an
 * action only on the person's own files that match its `for`.
 */
export const GET = api(async (request) => {
  await requireSession(request)
  return NextResponse.json({ actions: await menuActions() })
})
