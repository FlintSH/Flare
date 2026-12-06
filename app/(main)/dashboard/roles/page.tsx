import { RoleManager } from '@/components/roles/role-manager'

import { getConfig } from '@/lib/config'
import { sizeLimitBytes } from '@/lib/config/limits'
import { describeUploadDefaults } from '@/lib/uploads/instance-defaults'
import { accountLimits } from '@/lib/uploads/limits'
import { formatBytes } from '@/lib/utils/size'

import { requireDashboardPage } from '../page-access'

export default async function RolesPage() {
  await requireDashboardPage('/dashboard/roles')
  const config = await getConfig()
  const { quotas } = config.settings.general.storage
  // Everyone's limits are instance settings; the editor shows them in words.
  // An account with no other roles gets exactly these.
  const everyone = accountLimits(config, { permissions: [], roles: [] })
  return (
    <RoleManager
      everyone={{
        file: formatBytes(everyone.fileBytes),
        storage: quotas.enabled
          ? formatBytes(sizeLimitBytes(quotas.default))
          : 'unlimited',
        uploads: describeUploadDefaults(
          config.settings.general.storage.uploadDefaults
        ),
      }}
    />
  )
}
