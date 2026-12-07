import { DashboardWrapper } from '@/components/dashboard/dashboard-wrapper'
import { PluginActionQuestion } from '@/components/file/actions/plugin-actions'
import { ResumeAgentSignIn } from '@/components/integrations/resume-agent-sign-in'

import { getPageSession } from '@/lib/auth/page-session'
import { getConfig } from '@/lib/config'
import { maxUploadBytes } from '@/lib/config/limits'
import { hasPermission } from '@/lib/permissions/catalog'
import { pluginsNeedAttention } from '@/lib/plugins/notices'
import { savedUploadSettings } from '@/lib/uploads/saved-settings'

export default async function DashboardLayout({
  children,
}: {
  children: React.ReactNode
}) {
  const session = await getPageSession()
  const config = await getConfig()
  const maxSizeBytes = maxUploadBytes(config)
  // Drop and paste say what an upload will get before it starts.
  const saved =
    session?.user && hasPermission(session.user, 'files.upload')
      ? await savedUploadSettings(session.user.id)
      : null
  // A paused or failing plugin puts a dot by Plugins in the Admin menu.
  const attention = Boolean(
    session?.user &&
    hasPermission(session.user, 'plugins.manage') &&
    (await pluginsNeedAttention().catch(() => false))
  )

  return (
    <>
      <ResumeAgentSignIn />
      {/* What a plugin action that sends requests asks before it runs. */}
      <PluginActionQuestion />
      <DashboardWrapper
        showFooter={config.settings.general.credits.showFooter}
        maxUploadSize={maxSizeBytes}
        saved={saved}
        features={{ agents: config.settings.general.mcp.enabled }}
        attention={attention}
      >
        {children}
      </DashboardWrapper>
    </>
  )
}
