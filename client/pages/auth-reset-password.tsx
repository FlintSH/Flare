import { AlertCircle } from 'lucide-react'

import {
  AuthFooter,
  AuthShell,
  authLinkClassName,
} from '@/components/auth/auth-shell'
import { ResetPasswordForm } from '@/components/email/auth-forms'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'
import Link from '@/lib/router/link'
import { useSearchParams } from '@/lib/router/navigation'

export default function AuthResetPasswordPage() {
  const token = useSearchParams().get('token')

  if (!token) {
    return (
      <AuthShell title="Choose a new password">
        <Alert variant="destructive">
          <AlertCircle />
          <AlertDescription>
            This reset link is incomplete. Open the full link in your email.
          </AlertDescription>
        </Alert>
        <Button asChild className="mt-6 h-11 w-full">
          <Link href="/auth/forgot-password">Request a new link</Link>
        </Button>
        <AuthFooter>
          <Link href={LOCAL_SIGN_IN_PATH} className={authLinkClassName}>
            Back to sign in
          </Link>
        </AuthFooter>
      </AuthShell>
    )
  }

  return (
    <AuthShell title="Choose a new password">
      <ResetPasswordForm token={token} />
    </AuthShell>
  )
}
