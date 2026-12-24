import { LogIn } from 'lucide-react'

import { AuthShell } from '@/components/auth/auth-shell'
import { VerifyEmailForm } from '@/components/email/auth-forms'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

import { useSession } from '@/lib/auth/client'
import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'
import Link from '@/lib/router/link'
import { useSearchParams } from '@/lib/router/navigation'

export default function AuthVerifyEmailPage() {
  const searchParams = useSearchParams()
  const { data: session, status } = useSession()
  const emailToken = searchParams.get('token') ?? ''

  if (!emailToken && status !== 'loading' && !session?.user) {
    return (
      <AuthShell title="Confirm your email">
        <Alert variant="info" role="status">
          <LogIn />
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
