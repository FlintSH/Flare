import { requireSession } from '@/lib/http/access'
import { readJson } from '@/lib/http/request'
import { routes } from '@/lib/http/route'
import { ADMIN_PERMISSIONS } from '@/lib/permissions/admin-actions'
import { hasPermission } from '@/lib/permissions/catalog'
import { inspectSource, reviewLatest } from '@/lib/plugins/install'
import { SOURCE_BODY_LIMIT, inspectInput } from '@/lib/plugins/requests'
import { PluginError } from '@/lib/plugins/service'
import {
  SUGGESTION_BODY_LIMIT,
  spendOnSuggestion,
  suggestionChecks,
} from '@/lib/plugins/suggestion-limits'

const api = routes('/api/plugins/inspect', {
  failure: { message: 'Failed to read the plugin' },
})

/**
 * Reads a plugin without running it: the review for installing it, or for
 * applying it to an installed plugin, or that plugin's latest version, or
 * a draft's review with Flare's run of its tests. A
 * link is fetched by the server. A source Flare can't read answers
 * `{ ok: false, problems }`, each with its line when it has one.
 * Someone who suggests plugins can check only code they wrote, as a new
 * plugin, within a budget for each minute (`spendOnSuggestion`).
 */
export const POST = api(async (request) => {
  const { user } = await requireSession(request, ADMIN_PERMISSIONS.writePlugins)
  const manages = hasPermission(user, 'plugins.manage')
  const input = await readJson(request, inspectInput, {
    limit: manages ? SOURCE_BODY_LIMIT : SUGGESTION_BODY_LIMIT,
  })
  if (!manages) {
    if (!('source' in input) || input.pluginId)
      throw new PluginError('You can check only code you wrote.', 403)
    const limited = await spendOnSuggestion(
      user.id,
      suggestionChecks,
      input.source
    )
    if (limited) return limited
  }
  return 'latest' in input ? reviewLatest(input.pluginId) : inspectSource(input)
})
