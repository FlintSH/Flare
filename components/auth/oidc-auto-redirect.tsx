import { useEffect } from 'react'

import { AuthFooter, authLinkClassName } from '@/components/auth/auth-shell'
import { ErrorAlert } from '@/components/shared/error-alert'
import { Icons } from '@/components/shared/icons'
import { Button } from '@/components/ui/button'

import { signIn } from '@/lib/auth/client'
import { LOCAL_SIGN_IN_PATH, getOidcErrorMessage } from '@/lib/auth/sign-in'
import Link from '@/lib/router/link'

interface OidcAutoRedirectProps {
  buttonText: string
  errorCode?: string
}

function redirectToOidc() {
  signIn('oidc', { callbackUrl: '/dashboard' })
}

export function OidcAutoRedirect({
  buttonText,
  errorCode,
}: Readonly<OidcAutoRedirectProps>) {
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
        {errorCode ? (
          <ErrorAlert error={getOidcErrorMessage(errorCode)} />
        ) : (
          <p
            role="status"
            className="text-center text-sm leading-relaxed text-muted-foreground"
          >
            Taking you to your organization’s sign-in page…
          </p>
        )}
        <Button type="button" className="h-11 w-full" onClick={redirectToOidc}>
          {errorCode ? (
            buttonText
          ) : (
            <>
              <Icons.spinner className="animate-spin" />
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
