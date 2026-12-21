import { Suspense } from 'react'

import { Bot } from 'lucide-react'

import { AuthShell } from '@/components/auth/auth-shell'
import { LoginForm } from '@/components/auth/login-form'
import { OidcAutoRedirect } from '@/components/auth/oidc-auto-redirect'
import { Alert, AlertDescription } from '@/components/ui/alert'

import { isLocalSignIn } from '@/lib/auth/sign-in'
import { useSearchParams } from '@/lib/router/navigation'

import type { LoginPageData } from '../bootstrap'

export default function AuthLoginPage({ data }: { data: LoginPageData }) {
  const searchParams = useSearchParams()
  const localParam = searchParams.get('local') ?? undefined
  const errorCode = searchParams.get('error') ?? data.errorCode
  const oidcAutoRedirect =
    data.oidcAutoRedirect && !isLocalSignIn({ local: localParam })

  return (
    <AuthShell
      title={
        oidcAutoRedirect
          ? errorCode
            ? 'Sign-in failed'
            : 'Redirecting to sign-in'
          : 'Sign in'
      }
      description={
        oidcAutoRedirect
          ? 'Continue with your organization’s sign-in.'
          : undefined
      }
    >
      {data.agentWaiting && (
        <Alert variant="info" role="status" className="mb-4">
          <Bot aria-hidden="true" />
          <AlertDescription>
            Sign in to connect an agent to this account.
          </AlertDescription>
        </Alert>
      )}
      {oidcAutoRedirect ? (
        <OidcAutoRedirect
          buttonText={data.oidcButtonText}
          errorCode={errorCode}
        />
      ) : (
        <Suspense>
          <LoginForm
            registrationsEnabled={data.registrationsEnabled}
            disabledMessage={data.disabledMessage}
            oidcEnabled={data.oidcEnabled}
            oidcButtonText={data.oidcButtonText}
            recoveryEnabled={data.recoveryEnabled}
          />
        </Suspense>
      )}
    </AuthShell>
  )
}
