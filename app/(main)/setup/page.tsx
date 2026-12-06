import { redirect } from 'next/navigation'

import { SetupWizard } from '@/components/setup/setup-wizard'

import { getRequestSession } from '@/lib/auth/page-session'
import { getConfig, readConfigFilePins } from '@/lib/config'
import { isPinnedPath } from '@/lib/config/portable'
import { prisma } from '@/lib/database/prisma'
import { getDocumentationUrl } from '@/lib/documentation'
import { getEmailConfig } from '@/lib/email/config'
import { hasPermission } from '@/lib/permissions/catalog'
import { getBuildInfo } from '@/lib/releases'
import { getSetupSignInPath, getSetupStep } from '@/lib/setup/navigation'
import { isSetupComplete } from '@/lib/setup/status'

/** Registration choices a config file already made, which setup keeps. */
async function pinnedRegistrations() {
  const [config, pins] = await Promise.all([
    getConfig(),
    readConfigFilePins(prisma),
  ])
  const paths = pins?.paths ?? []
  const { registrations } = config.settings.general
  return {
    ...(isPinnedPath(paths, 'general.registrations.enabled') && {
      enabled: registrations.enabled,
    }),
    ...(isPinnedPath(paths, 'general.registrations.disabledMessage') && {
      disabledMessage: registrations.disabledMessage,
    }),
  }
}

export default async function SetupPage({
  searchParams,
}: {
  searchParams: Promise<{ step?: string }>
}) {
  const documentationUrl = getDocumentationUrl(getBuildInfo(), 'setup')
  if (!(await isSetupComplete()))
    return (
      <SetupWizard
        documentationUrl={documentationUrl}
        pinnedRegistrations={await pinnedRegistrations()}
      />
    )
  const [{ step }, session] = await Promise.all([
    searchParams,
    getRequestSession(),
  ])
  if (!session?.user?.id) redirect(getSetupSignInPath(step))
  if (!hasPermission(session.user, 'administrator')) redirect('/dashboard')
  const email = await getEmailConfig()
  return (
    <SetupWizard
      documentationUrl={documentationUrl}
      resumeStep={getSetupStep(step)}
      initialEmailEnabled={email.enabled}
      initialEmailRecoveryEnabled={email.enabled && email.recovery.enabled}
    />
  )
}
