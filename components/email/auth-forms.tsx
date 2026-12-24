import { useState } from 'react'

import { ArrowRight, CheckCircle2, Loader2 } from 'lucide-react'

import { AuthFooter, authLinkClassName } from '@/components/auth/auth-shell'
import { ErrorAlert } from '@/components/shared/error-alert'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'
import { apiRequest } from '@/lib/client/request'
import Link from '@/lib/router/link'
import {
  ACCOUNT_PASSWORD_MIN_LENGTH,
  PASSWORD_MAX_BYTES,
} from '@/lib/users/account-rules'

import { useFormRequest } from '@/hooks/use-form-request'

import { AccountEmail, useAccountEmailStatus } from './account-email'

function Feedback({ error, message }: { error: string; message: string }) {
  return (
    <div aria-live="polite" className="space-y-3 empty:sr-only">
      <ErrorAlert error={error} />
      {message && (
        <Alert variant="success" role="status">
          <CheckCircle2 />
          <AlertDescription>{message}</AlertDescription>
        </Alert>
      )}
    </div>
  )
}

export function ForgotPasswordForm() {
  const [email, setEmail] = useState('')
  const { busy, error, message, setMessage, run } = useFormRequest()
  const submit = (event: React.FormEvent) => {
    event.preventDefault()
    void run(async () => {
      const result = await apiRequest<{ message: string }>(
        '/api/auth/email/request-reset',
        { body: { email }, fallback: 'Couldn’t request a password reset.' }
      )
      setMessage(result.message)
    })
  }
  return (
    <div className="space-y-5">
      <form className="space-y-4" onSubmit={submit} aria-busy={busy}>
        <div className="space-y-2">
          <Label htmlFor="recovery-email">Email address</Label>
          <Input
            className="h-11"
            id="recovery-email"
            type="email"
            autoComplete="email"
            value={email}
            onChange={(event) => setEmail(event.target.value)}
            required
            disabled={busy}
          />
        </div>
        <Button className="h-11 w-full" type="submit" disabled={busy}>
          {busy ? 'Requesting…' : 'Send reset link'}
        </Button>
      </form>
      <Feedback error={error} message={message} />
      <AuthFooter>
        <Link href={LOCAL_SIGN_IN_PATH} className={authLinkClassName}>
          Back to sign in
        </Link>
      </AuthFooter>
    </div>
  )
}

export function ResetPasswordForm({ token }: { token: string }) {
  const [complete, setComplete] = useState(false)
  const { busy, error, setError, message, setMessage, run } = useFormRequest()
  const submit = (event: React.FormEvent<HTMLFormElement>) => {
    event.preventDefault()
    const data = new FormData(event.currentTarget)
    if (data.get('password') !== data.get('confirmPassword')) {
      setError('Passwords do not match.')
      return
    }
    void run(async () => {
      const result = await apiRequest<{ message: string }>(
        '/api/auth/email/reset',
        {
          body: { token, password: data.get('password') },
          fallback: 'Couldn’t reset your password.',
        }
      )
      setComplete(true)
      setMessage(result.message)
    })
  }
  return (
    <div className="space-y-5">
      {!complete && (
        <form className="space-y-4" onSubmit={submit} aria-busy={busy}>
          <div className="space-y-2">
            <Label htmlFor="reset-password">New password</Label>
            <Input
              className="h-11"
              id="reset-password"
              name="password"
              type="password"
              autoComplete="new-password"
              minLength={ACCOUNT_PASSWORD_MIN_LENGTH}
              maxLength={PASSWORD_MAX_BYTES}
              required
              disabled={busy}
            />
            <p className="text-sm text-muted-foreground">
              Use at least {ACCOUNT_PASSWORD_MIN_LENGTH} characters.
            </p>
          </div>
          <div className="space-y-2">
            <Label htmlFor="reset-confirm">Confirm new password</Label>
            <Input
              className="h-11"
              id="reset-confirm"
              name="confirmPassword"
              type="password"
              autoComplete="new-password"
              minLength={ACCOUNT_PASSWORD_MIN_LENGTH}
              maxLength={PASSWORD_MAX_BYTES}
              required
              disabled={busy}
            />
          </div>
          <Button className="h-11 w-full" type="submit" disabled={busy}>
            {busy ? 'Updating…' : 'Reset password'}
          </Button>
        </form>
      )}
      <Feedback error={error} message={message} />
      {complete ? (
        <Button asChild className="h-11 w-full">
          <Link href={LOCAL_SIGN_IN_PATH}>Sign in with your new password</Link>
        </Button>
      ) : (
        <AuthFooter>
          <Link href="/auth/forgot-password" className={authLinkClassName}>
            Request a new reset link
          </Link>
          <span aria-hidden="true"> · </span>
          <Link href={LOCAL_SIGN_IN_PATH} className={authLinkClassName}>
            Back to sign in
          </Link>
        </AuthFooter>
      )}
    </div>
  )
}

export function VerifyEmailForm({ token }: { token: string }) {
  const [complete, setComplete] = useState(false)
  const { busy, error, message, setMessage, run } = useFormRequest()
  const submit = () =>
    run(async () => {
      const result = await apiRequest<{ message: string }>(
        '/api/auth/email/verify',
        { body: { token }, fallback: 'Couldn’t confirm your email.' }
      )
      setMessage(result.message)
      setComplete(true)
    })
  if (!token) return <VerificationStatus />
  return (
    <div className="space-y-5">
      {!complete && (
        <>
          <p className="text-sm text-muted-foreground">
            Confirm your email address or the change you requested. If you
            didn’t request this, close this page.
          </p>
          <Button
            className="h-11 w-full"
            onClick={() => void submit()}
            disabled={busy}
          >
            {busy ? 'Confirming…' : 'Confirm email'}
          </Button>
        </>
      )}
      <Feedback error={error} message={message} />
      {complete ? (
        <Button asChild className="h-11 w-full">
          <Link href="/dashboard">
            Go to your files
            <ArrowRight className="ml-2 h-4 w-4" />
          </Link>
        </Button>
      ) : null}
      <AuthFooter>
        {!complete && (
          <>
            <Link href="/auth/verify-email" className={authLinkClassName}>
              Check status or request another email
            </Link>
            <span aria-hidden="true"> · </span>
          </>
        )}
        <Link href={LOCAL_SIGN_IN_PATH} className={authLinkClassName}>
          Back to sign in
        </Link>
      </AuthFooter>
    </div>
  )
}

function VerificationStatus() {
  const { status, error, refresh } = useAccountEmailStatus()
  if (error)
    return (
      <div className="space-y-4">
        <ErrorAlert error={error} />
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full"
          onClick={() => void refresh()}
        >
          Try again
        </Button>
        <AuthFooter>
          <Link className={authLinkClassName} href={LOCAL_SIGN_IN_PATH}>
            Sign in
          </Link>
        </AuthFooter>
      </div>
    )
  if (!status)
    return (
      <p
        className="flex items-center gap-2 text-sm text-muted-foreground"
        role="status"
      >
        <Loader2 className="h-4 w-4 animate-spin" />
        Checking your email status…
      </p>
    )
  if (!status.enabled)
    return (
      <div className="space-y-3">
        <p className="text-sm">Email verification is off.</p>
        <Button asChild className="h-11 w-full">
          <Link href="/dashboard">
            Go to your files
            <ArrowRight className="ml-2 h-4 w-4" />
          </Link>
        </Button>
      </div>
    )
  if (status.verified)
    return (
      <div className="space-y-3">
        <Feedback error="" message="Your email address is verified." />
        <Button asChild className="h-11 w-full">
          <Link href="/dashboard">
            Go to your files
            <ArrowRight className="ml-2 h-4 w-4" />
          </Link>
        </Button>
      </div>
    )
  return <AccountEmail status={status} refresh={refresh} restricted />
}
