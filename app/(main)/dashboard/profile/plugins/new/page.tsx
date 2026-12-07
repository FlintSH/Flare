import { redirect } from 'next/navigation'

import { SuggestEditor } from '@/components/plugins/suggest-editor'

import { getDocumentationUrl } from '@/lib/documentation'
import { hasPermission } from '@/lib/permissions/catalog'
import { suggestionToEdit } from '@/lib/plugins/drafts'
import { suggestsPlugins } from '@/lib/plugins/mine'
import { MY_PLUGINS_PAGE } from '@/lib/plugins/paths'
import { pluginsOn } from '@/lib/plugins/switch'
import { getBuildInfo } from '@/lib/releases'

import { requireDashboardPage } from '../../../page-access'

/**
 * Suggest a plugin: the editor for someone who suggests plugins, new or
 * for one of their suggestions still waiting. Administrators write
 * plugins on the Plugins page instead.
 */
export default async function SuggestPluginPage({
  searchParams,
}: {
  searchParams: Promise<{ draft?: string | string[] }>
}) {
  const { user } = await requireDashboardPage('/dashboard/profile')
  if (hasPermission(user, 'plugins.manage')) redirect('/dashboard/plugins/new')
  if (!suggestsPlugins(user) || !pluginsOn()) redirect(MY_PLUGINS_PAGE)
  const { draft: id } = await searchParams
  const draft =
    typeof id === 'string' ? await suggestionToEdit(id, user.id) : null
  // Installed or discarded by an administrator, withdrawn, or not theirs.
  if (id !== undefined && !draft) redirect(MY_PLUGINS_PAGE)
  return (
    <SuggestEditor
      draft={draft}
      reference={getDocumentationUrl(getBuildInfo(), 'write-plugins')}
    />
  )
}
