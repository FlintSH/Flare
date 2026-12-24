'use client'

import { useEffect, useState } from 'react'

import { AlertCircle } from 'lucide-react'

import { AuthFooter, authLinkClassName } from '@/components/auth/auth-shell'
import { Icons } from '@/components/shared/icons'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'

import { signIn } from '@/lib/auth/client'
import {
  LOCAL_SIGN_IN_PATH,
  SSO_START_FAILED,
  getOidcErrorMessage,
} from '@/lib/auth/sign-in'
import Link from '@/lib/router/link'

interface OidcAutoRedirectProps {
  buttonText: string
  errorCode?: string
}

export function OidcAutoRedirect({
  buttonText,
  errorCode,
}: Readonly<OidcAutoRedirectProps>) {
  const [startFailed, setStartFailed] = useState(false)
  const error = startFailed
    ? SSO_START_FAILED
    : errorCode && getOidcErrorMessage(errorCode)

  function redirectToOidc() {
    signIn('oidc', { callbackUrl: '/dashboard' }).catch(() =>
      setStartFailed(true)
    )
  }

  useEffect(() => {
    if (!errorCode) {
      redirectToOidc()
    }
    // Only auto-fire on first mount for a given error state,
    // or a persistently failing provider becomes a redirect loop.
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [])

  return (
    <div>
      <div className="space-y-6">
        {error ? (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        ) : (
          <p
            role="status"
            className="text-center text-sm leading-relaxed text-muted-foreground"
          >
            Taking you to your organization’s sign-in page…
          </p>
        )}
        <Button type="button" className="h-11 w-full" onClick={redirectToOidc}>
          {error ? (
            buttonText
          ) : (
            <>
              <Icons.spinner className="animate-spin" aria-hidden="true" />
              {buttonText}
            </>
          )}
        </Button>
      </div>
      <AuthFooter>
        <Link href={LOCAL_SIGN_IN_PATH} className={authLinkClassName}>
          Use local sign-in instead
        </Link>
      </AuthFooter>
    </div>
  )
}
