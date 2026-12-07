import { PluginsWorkspace } from '@/components/plugins/plugins-workspace'

import { pluginsView } from '@/lib/plugins/drafts'
import { pluginRuns } from '@/lib/plugins/service'

import { requireDashboardPage } from '../page-access'

export default async function PluginsPage({
  searchParams,
}: {
  searchParams: Promise<{ plugin?: string | string[] }>
}) {
  const session = await requireDashboardPage('/dashboard/plugins')
  const [list, { plugin }] = await Promise.all([pluginsView(), searchParams])
  const picked =
    typeof plugin === 'string' &&
    list.plugins.some((item) => item.id === plugin)
      ? plugin
      : null
  const shown = picked ?? list.plugins[0]?.id
  const runs = shown
    ? { plugin: shown, ...(await pluginRuns(shown, session.user.id)) }
    : null
  return <PluginsWorkspace initial={list} picked={picked} runs={runs} />
}
