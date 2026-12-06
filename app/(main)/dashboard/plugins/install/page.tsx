import { redirect } from 'next/navigation'

import { ReviewPlugin } from '@/components/plugins/review-plugin'

import { isExample } from '@/lib/plugins/examples'
import { reviewExample } from '@/lib/plugins/service'
import { pluginsOn } from '@/lib/plugins/switch'

import { requireDashboardPage } from '../../page-access'

/** The review an install ends on. Opening it runs nothing. */
export default async function InstallPluginPage({
  searchParams,
}: {
  searchParams: Promise<{ example?: string | string[] }>
}) {
  await requireDashboardPage('/dashboard/plugins')
  const { example } = await searchParams
  if (!isExample(example)) redirect('/dashboard/plugins')
  return (
    <ReviewPlugin review={await reviewExample(example)} off={!pluginsOn()} />
  )
}
