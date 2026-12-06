import { DashboardWrapper } from '@/components/dashboard/dashboard-wrapper'
import { ResumeAgentSignIn } from '@/components/integrations/resume-agent-sign-in'

import { getPageSession } from '@/lib/auth/page-session'
import { getConfig } from '@/lib/config'
import { switchedOffPermissions } from '@/lib/features'
import { hasPermission } from '@/lib/permissions/catalog'
import { accountLimits } from '@/lib/uploads/limits'
import { savedUploadSettings } from '@/lib/uploads/saved-settings'

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const session = await getPageSession()
  const config = await getConfig()
  // The drop zone refuses what the server would: this account's own limit.
  const maxSizeBytes = session?.user
    ? accountLimits(config, session.user).fileBytes
    : 0
  // Drop and paste say what an upload will get before it starts.
  const saved =
    session?.user && hasPermission(session.user, 'files.upload')
      ? await savedUploadSettings(session.user.id, session.user)
      : null

  return (
    <>
      <ResumeAgentSignIn />
      <DashboardWrapper
        showFooter={config.settings.general.credits.showFooter}
        maxUploadSize={maxSizeBytes}
        saved={saved}
        features={{ agents: config.settings.general.mcp.enabled }}
        switchedOff={switchedOffPermissions(config.settings.general.features)}
      >
        {children}
      </DashboardWrapper>
    </>
  )
}
