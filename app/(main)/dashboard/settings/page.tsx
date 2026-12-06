import { InstanceSettings } from '@/components/settings/instance-settings'

import { getConfig, readConfigFilePins } from '@/lib/config'
import { redactSettings } from '@/lib/config/views'
import { isAppearanceRecovery } from '@/lib/customization/recovery'
import { prisma } from '@/lib/database/prisma'
import { everyoneCanInvite } from '@/lib/invites/service'
import { hasPermission } from '@/lib/permissions/catalog'
import {
  SETTINGS_SECTIONS,
  SETTINGS_SECTION_ALIASES,
  readPreferenceSection,
} from '@/lib/preferences/navigation'
import { getBuildInfo } from '@/lib/releases'
import { publicOrigin } from '@/lib/security/public-origin'
import { uploadDefaultsFollowers } from '@/lib/uploads/instance-defaults'

import { requireDashboardPage } from '../page-access'

export default async function SettingsPage({
  searchParams,
}: {
  searchParams: Promise<{ section?: string | string[] }>
}) {
  const session = await requireDashboardPage('/dashboard/settings')
  const [config, recovery, params, inviteAccess, followers, pins] =
    await Promise.all([
      getConfig(),
      isAppearanceRecovery(),
      searchParams,
      everyoneCanInvite(),
      // Only whoever can change the defaults needs to know whom they reach.
      hasPermission(session.user, 'settings.storage')
        ? uploadDefaultsFollowers()
        : null,
      readConfigFilePins(prisma),
    ])
  return (
    <InstanceSettings
      initialConfig={redactSettings(config)}
      initialSection={readPreferenceSection(
        params.section,
        SETTINGS_SECTIONS,
        'general',
        SETTINGS_SECTION_ALIASES
      )}
      buildInfo={getBuildInfo()}
      recovery={recovery}
      initialEveryoneCanInvite={inviteAccess}
      publicAddress={publicOrigin()?.href.replace(/\/+$/, '') ?? null}
      uploadDefaultsFollowers={followers}
      pinnedSettings={pins?.paths ?? []}
    />
  )
}
