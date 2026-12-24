import { InstanceSettings } from '@/components/settings/instance-settings'

import type { SettingsPageData } from '../bootstrap'

export default function DashboardSettingsPage({
  data,
}: {
  data: SettingsPageData
}) {
  return <InstanceSettings {...data} />
}
