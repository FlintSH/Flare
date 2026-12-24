import { AuthShell } from '@/components/auth/auth-shell'
import { ForgotPasswordForm } from '@/components/email/auth-forms'
import { Button } from '@/components/ui/button'

import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'
import Link from '@/lib/router/link'

import type { ForgotPasswordPageData } from '../bootstrap'

export default function AuthForgotPasswordPage({
  data,
}: {
  data: ForgotPasswordPageData
}) {
  if (data.recoveryEnabled === false) {
    return (
      <AuthShell
        title="Forgot your password?"
        description="Email recovery is off. Ask your administrator for help signing in."
      >
        <Button asChild className="h-11 w-full">
          <Link href={LOCAL_SIGN_IN_PATH}>Back to sign in</Link>
        </Button>
      </AuthShell>
    )
  }

  return (
    <AuthShell
      title="Forgot your password?"
      description="Enter your account email for a reset link."
    >
      <ForgotPasswordForm recoveryEnabled={data.recoveryEnabled} />
    </AuthShell>
  )
}
