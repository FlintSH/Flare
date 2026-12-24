import { ProfileClient } from '@/components/profile'

import type { ProfilePageData } from '../bootstrap'

export default function DashboardProfilePage({
  data,
}: {
  data: ProfilePageData
}) {
  return <ProfileClient {...data} />
}
