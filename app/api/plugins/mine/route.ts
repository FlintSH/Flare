import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { myPlugins } from '@/lib/plugins/mine'

const api = routes('/api/plugins/mine', {
  failure: { message: 'Failed to load your plugins' },
})

/**
 * Profile › Plugins, for anyone signed in: the plugins they can turn on for
 * themselves, with their own settings and how each is doing for them, and
 * what runs for everyone.
 */
export const GET = api(async (request) => {
  const session = await requireSession(request)
  return myPlugins(session.user.id)
})
