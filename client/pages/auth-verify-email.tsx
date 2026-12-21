import { LogIn } from 'lucide-react'

import { AuthShell } from '@/components/auth/auth-shell'
import { VerifyEmailForm } from '@/components/email/auth-forms'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

import { useSession } from '@/lib/auth/client'
import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'
import Link from '@/lib/router/link'
import { useSearchParams } from '@/lib/router/navigation'

import type { VerifyEmailPageData } from '../bootstrap'

export default function AuthVerifyEmailPage({
  data,
}: {
  data?: VerifyEmailPageData | null
}) {
  const searchParams = useSearchParams()
  const { data: session, status } = useSession()
  const emailToken = searchParams.get('token') ?? data?.token ?? ''
  const signedIn = Boolean(session?.user) || Boolean(data?.signedIn)

  if (!emailToken && status !== 'loading' && !signedIn) {
    return (
      <AuthShell title="Confirm your email">
        <Alert variant="info" role="status">
          <LogIn aria-hidden="true" />
          <AlertDescription>
            Sign in to check your verification status or resend the email.
          </AlertDescription>
        </Alert>
        <Button asChild className="mt-6 h-11 w-full">
          <Link href={LOCAL_SIGN_IN_PATH}>Sign in</Link>
        </Button>
      </AuthShell>
    )
  }

  return (
    <AuthShell title="Confirm your email">
      <VerifyEmailForm token={emailToken} />
    </AuthShell>
  )
}
