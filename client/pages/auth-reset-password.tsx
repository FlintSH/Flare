import {
  AuthFooter,
  AuthShell,
  authLinkClassName,
} from '@/components/auth/auth-shell'
import { ResetPasswordForm } from '@/components/email/auth-forms'
import { ErrorAlert } from '@/components/shared/error-alert'
import { Button } from '@/components/ui/button'

import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'
import Link from '@/lib/router/link'
import { useSearchParams } from '@/lib/router/navigation'

import type { ResetPasswordPageData } from '../bootstrap'

export default function AuthResetPasswordPage({
  data,
}: {
  data?: ResetPasswordPageData | null
}) {
  const searchParams = useSearchParams()
  const token = searchParams.get('token') ?? data?.token ?? ''

  if (!token) {
    return (
      <AuthShell title="Choose a new password">
        <ErrorAlert error="This reset link is incomplete. Open the full link in your email." />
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
