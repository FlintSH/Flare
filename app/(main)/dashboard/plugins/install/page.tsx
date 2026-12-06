import { AddPluginPage } from '@/components/plugins/add-plugin-page'
import { ReviewPlugin } from '@/components/plugins/review-plugin'

import { isExample } from '@/lib/plugins/examples'
import { reviewExample } from '@/lib/plugins/install'
import { listPlugins } from '@/lib/plugins/service'
import { pluginsOn } from '@/lib/plugins/switch'

import { requireDashboardPage } from '../../page-access'

/**
 * Add plugin, and the review an install ends on. Opening it runs nothing:
 * a link is fetched only when the admin presses Review plugin.
 */
export default async function InstallPluginPage({
  searchParams,
}: {
  searchParams: Promise<{ example?: string | string[] }>
}) {
  await requireDashboardPage('/dashboard/plugins')
  const { example } = await searchParams
  if (!isExample(example)) {
    const { examples } = await listPlugins()
    return <AddPluginPage examples={examples} off={!pluginsOn()} />
  }
  return (
    <ReviewPlugin
      review={await reviewExample(example)}
      request={{ example }}
      off={!pluginsOn()}
    />
  )
}
