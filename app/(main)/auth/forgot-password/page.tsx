import Link from 'next/link'

import { AuthShell } from '@/components/auth/auth-shell'
import { ForgotPasswordForm } from '@/components/email/auth-forms'
import { Button } from '@/components/ui/button'

import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'
import { getEmailCapabilities } from '@/lib/email/config'

export const dynamic = 'force-dynamic'
export const metadata = {
  title: 'Reset your password · Flare',
  robots: { index: false, follow: false },
  referrer: 'no-referrer' as const,
}

async function recoveryAvailable() {
  try {
    return (await getEmailCapabilities()).recoveryEnabled
  } catch {
    // The form checks again in the browser and explains a failure there.
    return null
  }
}

export default async function ForgotPasswordPage() {
  const recoveryEnabled = await recoveryAvailable()
  if (recoveryEnabled === false)
    return (
      <AuthShell
        title="Forgot your password?"
        description="This instance can’t send reset emails. Ask your administrator for help signing in."
      >
        <Button asChild className="h-11 w-full">
          <Link href={LOCAL_SIGN_IN_PATH}>Back to sign in</Link>
        </Button>
      </AuthShell>
    )

  return (
    <AuthShell
      title="Forgot your password?"
      description="Enter your account email and we’ll send you a reset link."
    >
      <ForgotPasswordForm recoveryEnabled={recoveryEnabled} />
    </AuthShell>
  )
}
