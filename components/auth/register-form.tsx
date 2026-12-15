'use client'

import { useState } from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { AlertCircle, Info, MailCheck, TriangleAlert } from 'lucide-react'
import { signIn } from 'next-auth/react'

import { AuthFooter, authLinkClassName } from '@/components/auth/auth-shell'
import { RoleBadges } from '@/components/roles/role-badges'
import { Icons } from '@/components/shared/icons'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { LOCAL_SIGN_IN_PATH, SIGN_IN_PATH } from '@/lib/auth/sign-in'
import { RefusedRequest, apiRequest } from '@/lib/client/request'
import { ACCOUNT_PASSWORD_MIN_LENGTH } from '@/lib/users/account-policy'

/** Creates the account and signs in to it; returns what the server asks next. */
async function registerAndSignIn(account: {
  email: string
  password: string
  name: string
  invite?: string
}) {
  const { nextAction } = await apiRequest<{ nextAction?: string }>(
    '/api/auth/register',
    { body: account, fallback: 'Couldn’t create your account. Try again.' }
  )

  // react-doctor-disable-next-line react-doctor/server-sequential-independent-await -- signing in needs the account the request above creates
  const result = await signIn('credentials', {
    email: account.email,
    password: account.password,
    redirect: false,
  }).catch(() => null)

  return { nextAction, signedIn: Boolean(result?.ok && !result.error) }
}

function registerError(error: unknown) {
  return error instanceof RefusedRequest && error.code?.startsWith('invite_')
    ? `${error.message} Ask the person who invited you for a new link.`
    : error instanceof Error
      ? error.message
      : 'Couldn’t create your account. Try again.'
}

export function RegisterForm({
  invite,
  inviteRoles = [],
  notice,
  verificationRequired,
}: {
  invite?: string
  inviteRoles?: { id: string; name: string; color: string }[]
  notice?: string
  /** New accounts must confirm their address before using Flare. */
  verificationRequired: boolean
}) {
  const router = useRouter()
  const [isLoading, setIsLoading] = useState(false)
  const [needsSignIn, setNeedsSignIn] = useState(false)
  const [error, setError] = useState<string | null>(null)

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    setIsLoading(true)
    setError(null)

    const formData = new FormData(event.currentTarget)
    const email = formData.get('email') as string
    const password = formData.get('password') as string
    const confirmPassword = formData.get('confirmPassword') as string
    const name = formData.get('name') as string

    if (password !== confirmPassword) {
      setError('Enter the same password in both fields.')
      setIsLoading(false)
      return
    }

    if (password.length < ACCOUNT_PASSWORD_MIN_LENGTH) {
      setError(`Use at least ${ACCOUNT_PASSWORD_MIN_LENGTH} characters.`)
      setIsLoading(false)
      return
    }

    try {
      const { nextAction, signedIn } = await registerAndSignIn({
        email,
        password,
        name,
        ...(invite ? { invite } : {}),
      })
      if (!signedIn) {
        setNeedsSignIn(true)
        setIsLoading(false)
        return
      }
      router.push(
        nextAction === 'verify_email' ? '/auth/verify-email' : '/dashboard'
      )
    } catch (error) {
      setError(registerError(error))
    }
    setIsLoading(false)
  }

  if (needsSignIn) {
    return (
      <div className="space-y-5">
        <Alert variant="info" role="status">
          <Info aria-hidden="true" />
          <AlertDescription>
            Account created. Sign in with your email and password.
          </AlertDescription>
        </Alert>
        <Button asChild className="h-11 w-full">
          <Link href={LOCAL_SIGN_IN_PATH}>Sign in</Link>
        </Button>
      </div>
    )
  }

  return (
    <form onSubmit={onSubmit} aria-busy={isLoading}>
      {notice && (
        <Alert variant="warning" role="status" className="mb-4">
          <TriangleAlert aria-hidden="true" />
          <AlertDescription>{notice}</AlertDescription>
        </Alert>
      )}
      {inviteRoles.length > 0 && (
        <div className="mb-4 space-y-2 rounded-xl border bg-muted/30 p-3 text-sm">
          <p className="text-muted-foreground">You’ll join with these roles:</p>
          <RoleBadges roles={inviteRoles} />
        </div>
      )}
      {verificationRequired && (
        <Alert variant="info" role="status" className="mb-4">
          <MailCheck aria-hidden="true" />
          <AlertDescription>
            We’ll ask you to confirm your email before using your account.
          </AlertDescription>
        </Alert>
      )}
      <div className="space-y-4">
        <div className="space-y-2">
          <Label className="text-sm font-medium" htmlFor="name">
            Username
          </Label>
          <Input
            id="name"
            name="name"
            required
            disabled={isLoading}
            className="h-11 bg-background/50 focus:bg-background transition-colors"
            autoComplete="username"
            autoFocus
          />
        </div>
        <div className="space-y-2">
          <Label className="text-sm font-medium" htmlFor="email">
            Email address
          </Label>
          <Input
            id="email"
            name="email"
            type="email"
            placeholder="name@example.com"
            required
            disabled={isLoading}
            className="h-11 bg-background/50 focus:bg-background transition-colors"
            autoComplete="email"
          />
        </div>
        <div className="space-y-2">
          <Label className="text-sm font-medium" htmlFor="password">
            Password
          </Label>
          <Input
            id="password"
            name="password"
            type="password"
            required
            disabled={isLoading}
            className="h-11 bg-background/50 focus:bg-background transition-colors"
            autoComplete="new-password"
            minLength={ACCOUNT_PASSWORD_MIN_LENGTH}
            aria-describedby="password-hint"
          />
          <p
            id="password-hint"
            className="text-xs leading-relaxed text-muted-foreground"
          >
            {`At least ${ACCOUNT_PASSWORD_MIN_LENGTH} characters.`}
          </p>
        </div>
        <div className="space-y-2">
          <Label className="text-sm font-medium" htmlFor="confirmPassword">
            Confirm password
          </Label>
          <Input
            id="confirmPassword"
            name="confirmPassword"
            type="password"
            required
            disabled={isLoading}
            className="h-11 bg-background/50 focus:bg-background transition-colors"
            autoComplete="new-password"
          />
        </div>
        {error && (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
      <div className="pt-6">
        <Button type="submit" className="h-11 w-full" disabled={isLoading}>
          {isLoading ? (
            <>
              <Icons.spinner className="animate-spin" aria-hidden="true" />
              Creating account…
            </>
          ) : (
            'Create account'
          )}
        </Button>
      </div>
      <AuthFooter>
        Already have an account?{' '}
        <Link href={SIGN_IN_PATH} className={authLinkClassName}>
          Sign in
        </Link>
      </AuthFooter>
    </form>
  )
}
