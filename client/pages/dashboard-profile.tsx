import { ProfileClient } from '@/components/profile'

import type { ProfilePageData } from '../bootstrap'

export default function DashboardProfilePage({
  data,
}: {
  data: ProfilePageData
}) {
  return (
    <ProfileClient
      user={data.user}
      quotasEnabled={data.quotasEnabled}
      formattedQuota={data.formattedQuota}
      formattedUsed={data.formattedUsed}
      usagePercentage={data.usagePercentage}
      initialSection={data.initialSection}
      initialEmbed={data.initialEmbed}
      appearance={data.appearance}
      invitesInUsers={data.invitesInUsers}
      uploadBase={data.uploadBase}
    />
  )
}
