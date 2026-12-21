import { InstanceSettings } from '@/components/settings/instance-settings'

import type { SettingsPageData } from '../bootstrap'

export default function DashboardSettingsPage({
  data,
}: {
  data: SettingsPageData
}) {
  return (
    <InstanceSettings
      initialConfig={data.initialConfig}
      initialSection={data.initialSection}
      buildInfo={data.buildInfo}
      recovery={data.recovery}
      initialEveryoneCanInvite={data.initialEveryoneCanInvite}
      publicAddress={data.publicAddress}
    />
  )
}
