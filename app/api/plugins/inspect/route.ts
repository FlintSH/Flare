import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { inspectSource, reviewLatest } from '@/lib/plugins/install'
import { SOURCE_BODY_LIMIT, inspectInput } from '@/lib/plugins/requests'

const api = routes('/api/plugins/inspect', {
  failure: { message: 'Failed to read the plugin' },
})

/**
 * Reads a plugin without running it: the review for installing it, or for
 * applying it to an installed plugin, or that plugin's latest version, or
 * a draft's review with Flare's run of its tests. A
 * link is fetched by the server. A source Flare can't read answers
 * `{ ok: false, problems }`, each with its line when it has one.
 */
export const POST = api(async (request) => {
  await requireSession(request, ADMIN_PERMISSIONS.managePlugins)
  const input = await readJson(request, inspectInput, {
    limit: SOURCE_BODY_LIMIT,
  })
  return 'latest' in input ? reviewLatest(input.pluginId) : inspectSource(input)
})
