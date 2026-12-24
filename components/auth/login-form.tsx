'use client'

import { useEffect, useLayoutEffect, useRef, useState } from 'react'

import { consumeEarlyLoginState } from '@/client/bootstrap'
import { AlertCircle, ArrowLeft, Fingerprint, ShieldCheck } from 'lucide-react'

import { AuthFooter, authLinkClassName } from '@/components/auth/auth-shell'
import {
  signInWithPasskey,
  usePasskeysSupported,
} from '@/components/auth/passkey-sign-in'
import { passkeyError } from '@/components/auth/security-api'
import { Icons } from '@/components/shared/icons'
import { Alert, AlertDescription } from '@/components/ui/alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { signIn } from '@/lib/auth/client'
import {
  RECOVERY_CODE_INPUT_LENGTH,
  SECURITY_CODE_MAX_LENGTH,
  TOTP_CODE_PATTERN,
  TOTP_DIGITS,
  TOTP_PLACEHOLDER,
} from '@/lib/auth/security/policy'
import {
  SSO_START_FAILED,
  SignInError,
  TOO_MANY_SIGN_IN_ATTEMPTS,
  getOidcErrorMessage,
} from '@/lib/auth/sign-in'
import Link from '@/lib/router/link'
import { useRouter, useSearchParams } from '@/lib/router/navigation'
import { getSetupResumePathAfterSignIn } from '@/lib/setup/navigation'
import { cn } from '@/lib/utils'

const disabledLink = 'disabled:cursor-not-allowed disabled:opacity-50'

const FAILED = 'Couldn’t sign in. Try again.'

type Loading = 'password' | 'passkey' | 'oidc' | null

interface LoginFormProps {
  registrationsEnabled: boolean
  disabledMessage: string
  oidcEnabled?: boolean
  oidcButtonText?: string
  /** Link to password recovery by email. */
  recoveryEnabled: boolean
}

type SignInResult = Awaited<ReturnType<typeof signIn>>

/** What a password sign-in's answer asks the form to do next. */
function credentialOutcome(
  result: SignInResult,
  twoFactorRequired: boolean
): 'two-factor' | 'passkey' | 'signed-in' | { error: string } {
  if (result?.error === SignInError.TwoFactorRequired) return 'two-factor'
  if (result?.error === SignInError.PasskeyRequired) return 'passkey'
  if (!result || result.error)
    return {
      error:
        result?.error === SignInError.TooManyAttempts
          ? TOO_MANY_SIGN_IN_ATTEMPTS
          : twoFactorRequired
            ? 'That code didn’t work. Try a new authenticator code or an unused recovery code. If that fails, go back and check your password.'
            : 'Invalid email or password',
    }
  return 'signed-in'
}

/** The error a passkey recovery sign-in's answer shows, or null when it worked. */
function recoveryError(result: SignInResult) {
  if (result?.ok && !result.error) return null
  return result?.error === SignInError.TooManyAttempts
    ? TOO_MANY_SIGN_IN_ATTEMPTS
    : 'Couldn’t sign in. Check your email and use an unused code from your latest set of passkey recovery codes.'
}

export function LoginForm({
  registrationsEnabled,
  disabledMessage,
  oidcEnabled = false,
  oidcButtonText = 'Sign in with SSO',
  recoveryEnabled,
}: Readonly<LoginFormProps>) {
  const router = useRouter()
  const searchParams = useSearchParams()
  const [loading, setLoading] = useState<Loading>(null)
  // An SSO sign-in that failed comes back with its reason in the address.
  const [error, setError] = useState<string | null>(() => {
    const errorCode = searchParams.get('error')
    return errorCode ? getOidcErrorMessage(errorCode) : null
  })
  const [shownParams, setShownParams] = useState(searchParams)
  if (shownParams !== searchParams) {
    setShownParams(searchParams)
    const errorCode = searchParams.get('error')
    if (errorCode) setError(getOidcErrorMessage(errorCode))
  }
  const passkeysSupported = usePasskeysSupported()
  const [twoFactorRequired, setTwoFactorRequired] = useState(false)
  const [useRecoveryCode, setUseRecoveryCode] = useState(false)
  const [passkeyRecovery, setPasskeyRecovery] = useState(false)
  // Credentials stay in memory only while completing the second factor.
  const pendingCredentials = useRef<{ email: string; password: string } | null>(
    null
  )
  const formRef = useRef<HTMLFormElement>(null)
  const earlySubmitRef = useRef<{ email: string; password: string } | null>(
    null
  )
  const busy = loading !== null

  useLayoutEffect(() => {
    const early = consumeEarlyLoginState()
    if (!early) return
    const form = formRef.current
    if (form) {
      const emailInput = form.elements.namedItem(
        'email'
      ) as HTMLInputElement | null
      const passwordInput = form.elements.namedItem(
        'password'
      ) as HTMLInputElement | null
      if (emailInput && early.email) emailInput.value = early.email
      if (passwordInput && early.password) passwordInput.value = early.password
      const focusTarget =
        early.activeId === 'email'
          ? emailInput
          : early.activeId === 'password'
            ? passwordInput
            : null
      if (focusTarget) {
        focusTarget.focus({ preventScroll: true })
        if (
          typeof early.selectionStart === 'number' &&
          typeof early.selectionEnd === 'number'
        ) {
          try {
            focusTarget.setSelectionRange(
              early.selectionStart,
              early.selectionEnd
            )
          } catch {
            // Some input types do not support selection ranges.
          }
        }
      }
    }
    if (early.submitted && early.email && early.password) {
      earlySubmitRef.current = {
        email: early.email,
        password: early.password,
      }
    }
  }, [])

  useEffect(() => {
    const queued = earlySubmitRef.current
    if (!queued) return
    earlySubmitRef.current = null
    setLoading('password')
    setError(null)
    void signInWithPassword(new FormData(), queued)
    // eslint-disable-next-line react-hooks/exhaustive-deps -- one-shot handoff from pre-rendered login shell
  }, [])

  useEffect(
    () => () => {
      pendingCredentials.current = null
    },
    []
  )

  function finishSignIn() {
    pendingCredentials.current = null
    // Only allow these fixed callbacks on the current origin.
    router.push(getSetupResumePathAfterSignIn(searchParams) ?? '/dashboard')
    router.refresh()
  }

  /** Leaves the second factor, into passkey recovery or back to the start. */
  function restart(recovery: boolean) {
    pendingCredentials.current = null
    setTwoFactorRequired(false)
    setUseRecoveryCode(false)
    setPasskeyRecovery(recovery)
    setError(null)
  }

  async function onOidcSignIn() {
    setLoading('oidc')
    setError(null)
    try {
      await signIn('oidc', { callbackUrl: '/dashboard' })
    } catch {
      setError(SSO_START_FAILED)
      setLoading(null)
    }
  }

  async function onPasskeySignIn() {
    setLoading('passkey')
    setError(null)
    try {
      await signInWithPasskey()
      finishSignIn()
    } catch (cause) {
      setError(passkeyError(cause))
    }
    setLoading(null)
  }

  async function recoverWithCode(data: FormData) {
    try {
      const result = await signIn('passkey-recovery', {
        email: data.get('email'),
        code: data.get('code'),
        redirect: false,
        callbackUrl: '/dashboard',
      })
      const problem = recoveryError(result)
      if (problem) setError(problem)
      else finishSignIn()
    } catch {
      setError(FAILED)
    }
    setLoading(null)
  }

  async function signInWithPassword(
    data: FormData,
    credentials: { email: string; password: string }
  ) {
    try {
      const result = await signIn('credentials', {
        ...credentials,
        ...(twoFactorRequired ? { code: data.get('code') } : {}),
        redirect: false,
        callbackUrl: '/dashboard',
      })
      const outcome = credentialOutcome(result, twoFactorRequired)
      if (outcome === 'two-factor') {
        pendingCredentials.current = credentials
        setTwoFactorRequired(true)
      } else if (outcome === 'passkey') {
        pendingCredentials.current = null
        setTwoFactorRequired(false)
        setError(
          'Use a registered passkey or a passkey recovery code. This account blocks password and SSO sign-in.'
        )
      } else if (outcome === 'signed-in') {
        finishSignIn()
      } else {
        setError(outcome.error)
      }
    } catch {
      setError(FAILED)
    }
    setLoading(null)
  }

  async function onSubmit(event: React.FormEvent<HTMLFormElement>) {
    event.preventDefault()
    if (busy) return
    setLoading('password')
    setError(null)
    const data = new FormData(event.currentTarget)
    if (passkeyRecovery) return recoverWithCode(data)
    const credentials = twoFactorRequired
      ? pendingCredentials.current
      : {
          email: data.get('email') as string,
          password: data.get('password') as string,
        }
    if (!credentials) {
      setTwoFactorRequired(false)
      setLoading(null)
      return
    }
    return signInWithPassword(data, credentials)
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} aria-busy={busy}>
      <div className="space-y-4">
        {passkeyRecovery ? (
          <PasskeyRecoveryFields busy={busy} />
        ) : twoFactorRequired ? (
          <TwoFactorFields
            busy={busy}
            useRecoveryCode={useRecoveryCode}
            onToggle={() => {
              setUseRecoveryCode(!useRecoveryCode)
              setError(null)
            }}
          />
        ) : (
          <PasswordFields busy={busy} recoveryEnabled={recoveryEnabled} />
        )}
        {error && (
          <Alert variant="destructive">
            <AlertCircle aria-hidden="true" />
            <AlertDescription>{error}</AlertDescription>
          </Alert>
        )}
      </div>
      <div className="pt-6">
        <Button type="submit" className="h-11 w-full" disabled={busy}>
          <SubmitLabel
            loading={loading === 'password'}
            passkeyRecovery={passkeyRecovery}
            twoFactorRequired={twoFactorRequired}
          />
        </Button>
      </div>
      {(twoFactorRequired || passkeyRecovery) && (
        <Button
          type="button"
          variant="ghost"
          className="mt-3 h-11 w-full"
          disabled={busy}
          onClick={() => restart(false)}
        >
          <ArrowLeft aria-hidden="true" />
          Back to sign in
        </Button>
      )}
      {!twoFactorRequired &&
        !passkeyRecovery &&
        (passkeysSupported || oidcEnabled) && (
          <OtherSignIns
            busy={busy}
            loading={loading}
            passkeysSupported={passkeysSupported}
            oidcEnabled={oidcEnabled}
            oidcButtonText={oidcButtonText}
            onPasskeySignIn={onPasskeySignIn}
            onOidcSignIn={onOidcSignIn}
          />
        )}
      {!passkeyRecovery && (
        // The link keeps a full-size touch target.
        <p className="mt-2 text-center text-sm">
          <button
            type="button"
            className={cn(
              authLinkClassName,
              disabledLink,
              'inline-flex min-h-10 items-center'
            )}
            disabled={busy}
            onClick={() => restart(true)}
          >
            Use a passkey recovery code
          </button>
        </p>
      )}
      <AuthFooter>
        {registrationsEnabled ? (
          <>
            New here?{' '}
            <Link href="/auth/register" className={authLinkClassName}>
              Create an account
            </Link>
          </>
        ) : (
          disabledMessage ||
          'Registration is closed. Contact your administrator for an account.'
        )}
      </AuthFooter>
    </form>
  )
}

function SubmitLabel({
  loading,
  passkeyRecovery,
  twoFactorRequired,
}: {
  loading: boolean
  passkeyRecovery: boolean
  twoFactorRequired: boolean
}) {
  if (loading)
    return (
      <>
        <Icons.spinner className="animate-spin" aria-hidden="true" />
        Signing in…
      </>
    )
  if (passkeyRecovery) return 'Sign in with recovery code'
  if (twoFactorRequired) return 'Verify and sign in'
  return 'Sign in'
}

function PasskeyRecoveryFields({ busy }: { busy: boolean }) {
  return (
    <>
      <div className="space-y-2 rounded-xl border bg-muted/30 p-4">
        <h2 className="font-semibold tracking-tight">Recover passkey access</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          When you require passkeys, Flare gives you recovery codes. Use an
          unused code from your latest set for full access. Authenticator
          recovery codes won’t work here.
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="passkey-recovery-email">Email</Label>
        <Input
          id="passkey-recovery-email"
          name="email"
          type="email"
          autoComplete="email"
          required
          disabled={busy}
          className="h-11"
          autoFocus
        />
      </div>
      <div className="space-y-2">
        <Label htmlFor="passkey-recovery-code">Passkey recovery code</Label>
        <Input
          id="passkey-recovery-code"
          name="code"
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          maxLength={SECURITY_CODE_MAX_LENGTH}
          required
          disabled={busy}
          data-sensitive="true"
          className="h-11 font-mono"
        />
      </div>
    </>
  )
}

function TwoFactorFields({
  busy,
  useRecoveryCode,
  onToggle,
}: {
  busy: boolean
  useRecoveryCode: boolean
  onToggle: () => void
}) {
  return (
    <>
      <div className="space-y-2 rounded-xl border bg-muted/30 p-4">
        <ShieldCheck className="h-5 w-5 text-primary" aria-hidden="true" />
        <h2 className="font-semibold tracking-tight">Verify your identity</h2>
        <p className="text-sm leading-relaxed text-muted-foreground">
          {useRecoveryCode
            ? 'Enter a recovery code from two-factor setup. Each code works once.'
            : 'Enter the six-digit code from your authenticator app.'}
        </p>
      </div>
      <div className="space-y-2">
        <Label htmlFor="login-code">
          {useRecoveryCode ? 'Recovery code' : 'Authenticator code'}
        </Label>
        <Input
          key={String(useRecoveryCode)}
          id="login-code"
          name="code"
          inputMode={useRecoveryCode ? 'text' : 'numeric'}
          placeholder={useRecoveryCode ? undefined : TOTP_PLACEHOLDER}
          autoComplete="one-time-code"
          autoCapitalize="none"
          spellCheck={false}
          pattern={useRecoveryCode ? undefined : TOTP_CODE_PATTERN}
          maxLength={useRecoveryCode ? RECOVERY_CODE_INPUT_LENGTH : TOTP_DIGITS}
          required
          disabled={busy}
          autoFocus
          data-sensitive="true"
          className="h-11 bg-background/50 font-mono tracking-wider"
        />
      </div>
      <button
        type="button"
        className={cn(authLinkClassName, 'text-sm', disabledLink)}
        disabled={busy}
        onClick={onToggle}
      >
        {useRecoveryCode ? 'Use an authenticator code' : 'Use a recovery code'}
      </button>
    </>
  )
}

function PasswordFields({
  busy,
  recoveryEnabled,
}: {
  busy: boolean
  recoveryEnabled: boolean
}) {
  return (
    <>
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
          disabled={busy}
          className="h-11 bg-background/50 focus:bg-background transition-colors"
          autoComplete="email"
          autoFocus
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
          disabled={busy}
          className="h-11 bg-background/50 focus:bg-background transition-colors"
          autoComplete="current-password"
          data-sensitive="true"
        />
        {recoveryEnabled && (
          <p className="text-right text-sm">
            <Link href="/auth/forgot-password" className={authLinkClassName}>
              Forgot your password?
            </Link>
          </p>
        )}
      </div>
    </>
  )
}

/** Passkey and SSO, under a rule that reads Or. */
function OtherSignIns({
  busy,
  loading,
  passkeysSupported,
  oidcEnabled,
  oidcButtonText,
  onPasskeySignIn,
  onOidcSignIn,
}: {
  busy: boolean
  loading: Loading
  passkeysSupported: boolean
  oidcEnabled: boolean
  oidcButtonText: string
  onPasskeySignIn: () => void
  onOidcSignIn: () => void
}) {
  return (
    <div className="space-y-3 pt-5">
      {/* The rules sit on the card itself, so the label needs no fill. */}
      <div className="flex items-center gap-3 pb-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
        Or
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
      </div>
      {passkeysSupported && (
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full"
          disabled={busy}
          onClick={onPasskeySignIn}
        >
          {loading === 'passkey' ? (
            <>
              <Icons.spinner className="animate-spin" aria-hidden="true" />
              Waiting for your passkey…
            </>
          ) : (
            <>
              <Fingerprint aria-hidden="true" />
              Sign in with a passkey
            </>
          )}
        </Button>
      )}
      {oidcEnabled && (
        <Button
          type="button"
          variant="outline"
          className="h-11 w-full"
          disabled={busy}
          onClick={onOidcSignIn}
        >
          {loading === 'oidc' ? (
            <>
              <Icons.spinner className="animate-spin" aria-hidden="true" />
              Redirecting…
            </>
          ) : (
            oidcButtonText
          )}
        </Button>
      )}
    </div>
  )
}
