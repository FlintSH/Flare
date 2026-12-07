import { requireSession } from '@/lib/http/access'
import { routes } from '@/lib/http/route'
import { myPlugins, suggestsPlugins } from '@/lib/plugins/mine'

const api = routes('/api/plugins/mine', {
  failure: { message: 'Failed to load your plugins' },
})

/**
 * Profile › Plugins, for anyone signed in: the plugins they can turn on for
 * themselves, with their own settings and how each is doing for them, and
 * what runs for everyone, and their suggestions if they suggest plugins.
 */
export const GET = api(async (request) => {
  const { user } = await requireSession(request)
  return myPlugins(user.id, { suggests: suggestsPlugins(user) })
})
