import { WrappedStory } from '@/components/wrapped/wrapped-story'

import { requireDashboardPage } from '../../page-access'

export default async function WrappedPage({
  searchParams,
}: {
  searchParams: Promise<{ year?: string | string[] }>
}) {
  await requireDashboardPage('/dashboard/profile')
  const { year } = await searchParams
  const asked =
    typeof year === 'string' && /^\d{4}$/.test(year) ? Number(year) : null
  return <WrappedStory initialYear={asked} />
}
