import { redirect } from 'next/navigation'

import { Welcome } from '@/components/auth/welcome'

import { getRequestSession } from '@/lib/auth/page-session'
import { SIGN_IN_PATH } from '@/lib/auth/sign-in'
import { getConfig } from '@/lib/config'
import { SETUP_PATH } from '@/lib/setup/navigation'
import { isSetupComplete } from '@/lib/setup/status'

export const dynamic = 'force-dynamic'

export default async function HomePage({
  searchParams,
}: {
  searchParams: Promise<{ preview?: string }>
}) {
  // Settings links here so a signed-in administrator can see the welcome
  // page too; it holds nothing a visitor couldn't see.
  const preview = (await searchParams).preview === 'welcome'
  const setupComplete = await isSetupComplete()

  if (!setupComplete) {
    redirect(SETUP_PATH)
  }

  const session = await getRequestSession()

  if (session?.user && !preview) {
    redirect('/dashboard')
  }

  // Signed-out visitors get the sign-in page unless the instance chose a
  // welcome page.
  const { general } = (await getConfig()).settings
  if (general.frontDoor !== 'welcome' && !preview) redirect(SIGN_IN_PATH)

  return (
    <Welcome
      registrationsEnabled={general.registrations.enabled}
      disabledMessage={general.registrations.disabledMessage}
    />
  )
}
