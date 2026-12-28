import { useState } from 'react'

import { ArrowLeft, Fingerprint, ShieldCheck } from 'lucide-react'

import { AuthFooter, authLinkClassName } from '@/components/auth/auth-shell'
import { AuthButton, AuthField } from '@/components/auth/form-controls'
import {
  canUsePasskeys,
  signInWithPasskey,
} from '@/components/auth/passkey-sign-in'
import { passkeyError } from '@/components/auth/security-api'
import { ErrorAlert } from '@/components/shared/error-alert'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { signInWith, signInWithSso } from '@/lib/auth/client'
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

type Credentials = { email: string; password: string }

type SignInResult = Awaited<ReturnType<typeof signInWith>>

/** What a password sign-in's answer asks the form to do next. */
function credentialOutcome(
  result: SignInResult,
  twoFactorRequired: boolean
): 'two-factor' | 'passkey' | 'signed-in' | { error: string } {
  if (result.error === SignInError.TwoFactorRequired) return 'two-factor'
  if (result.error === SignInError.PasskeyRequired) return 'passkey'
  if (result.error)
    return {
      error:
        result.error === SignInError.TooManyAttempts
          ? TOO_MANY_SIGN_IN_ATTEMPTS
          : twoFactorRequired
            ? 'That code didn’t work. Try a new authenticator code or an unused recovery code. If that fails, go back and check your password.'
            : 'Invalid email or password',
    }
  return 'signed-in'
}

/** The error a passkey recovery sign-in's answer shows, or null when it worked. */
function recoveryError(result: SignInResult) {
  if (result.ok) return null
  return result.error === SignInError.TooManyAttempts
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
  const passkeysSupported = canUsePasskeys()
  // The password sign-in waiting for its second factor, kept only in memory.
  const [pending, setPending] = useState<Credentials | null>(null)
  const twoFactorRequired = pending !== null
  const [useRecoveryCode, setUseRecoveryCode] = useState(false)
  const [passkeyRecovery, setPasskeyRecovery] = useState(false)
  const busy = loading !== null

  function finishSignIn() {
    // Only allow these fixed callbacks on the current origin.
    router.push(getSetupResumePathAfterSignIn(searchParams) ?? '/dashboard')
    router.refresh()
  }

  /** Leaves the second factor, into passkey recovery or back to the start. */
  function restart(recovery: boolean) {
    setPending(null)
    setUseRecoveryCode(false)
    setPasskeyRecovery(recovery)
    setError(null)
  }

  async function onOidcSignIn() {
    setLoading('oidc')
    setError(null)
    try {
      await signInWithSso('/dashboard')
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
      const result = await signInWith('passkey-recovery', {
        email: String(data.get('email')),
        code: String(data.get('code')),
      })
      const problem = recoveryError(result)
      if (problem) setError(problem)
      else finishSignIn()
    } catch {
      setError(FAILED)
    }
    setLoading(null)
  }

  async function signInWithPassword(data: FormData, credentials: Credentials) {
    try {
      const result = await signInWith('credentials', {
        ...credentials,
        ...(twoFactorRequired ? { code: String(data.get('code')) } : {}),
      })
      const outcome = credentialOutcome(result, twoFactorRequired)
      if (outcome === 'two-factor') {
        setPending(credentials)
      } else if (outcome === 'passkey') {
        setPending(null)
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
    return signInWithPassword(
      data,
      pending ?? {
        email: data.get('email') as string,
        password: data.get('password') as string,
      }
    )
  }

  return (
    <form onSubmit={onSubmit} aria-busy={busy}>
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
        <ErrorAlert error={error} />
      </div>
      <div className="pt-6">
        <AuthButton
          type="submit"
          disabled={busy}
          pending={loading === 'password' && 'Signing in…'}
        >
          {passkeyRecovery
            ? 'Sign in with recovery code'
            : twoFactorRequired
              ? 'Verify and sign in'
              : 'Sign in'}
        </AuthButton>
      </div>
      {(twoFactorRequired || passkeyRecovery) && (
        <Button
          type="button"
          variant="ghost"
          className="mt-3 h-11 w-full"
          disabled={busy}
          onClick={() => restart(false)}
        >
          <ArrowLeft />
          Back to sign in
        </Button>
      )}
      {!twoFactorRequired &&
        !passkeyRecovery &&
        (passkeysSupported || oidcEnabled) && (
          <OtherSignIns>
            {passkeysSupported && (
              <AuthButton
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onPasskeySignIn}
                pending={loading === 'passkey' && 'Waiting for your passkey…'}
              >
                <Fingerprint />
                Sign in with a passkey
              </AuthButton>
            )}
            {oidcEnabled && (
              <AuthButton
                type="button"
                variant="outline"
                disabled={busy}
                onClick={onOidcSignIn}
                pending={loading === 'oidc' && 'Redirecting…'}
              >
                {oidcButtonText}
              </AuthButton>
            )}
          </OtherSignIns>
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
      <AuthField
        label="Email"
        id="passkey-recovery-email"
        name="email"
        type="email"
        autoComplete="email"
        disabled={busy}
        className="h-11"
        autoFocus
      />
      <AuthField
        label="Passkey recovery code"
        id="passkey-recovery-code"
        name="code"
        autoComplete="one-time-code"
        autoCapitalize="none"
        spellCheck={false}
        maxLength={SECURITY_CODE_MAX_LENGTH}
        disabled={busy}
        data-sensitive="true"
        className="h-11 font-mono"
      />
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
        <ShieldCheck className="h-5 w-5 text-primary" />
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
      <AuthField
        label="Email address"
        name="email"
        type="email"
        placeholder="name@example.com"
        disabled={busy}
        autoComplete="email"
        autoFocus
      />
      <AuthField
        label="Password"
        name="password"
        type="password"
        disabled={busy}
        autoComplete="current-password"
        data-sensitive="true"
      >
        {recoveryEnabled && (
          <p className="text-right text-sm">
            <Link href="/auth/forgot-password" className={authLinkClassName}>
              Forgot your password?
            </Link>
          </p>
        )}
      </AuthField>
    </>
  )
}

/** Passkey and SSO, under a rule that reads Or. */
function OtherSignIns({ children }: { children: React.ReactNode }) {
  return (
    <div className="space-y-3 pt-5">
      {/* The rules sit on the card itself, so the label needs no fill. */}
      <div className="flex items-center gap-3 pb-2 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground">
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
        Or
        <span className="h-px flex-1 bg-border" aria-hidden="true" />
      </div>
      {children}
    </div>
  )
}
