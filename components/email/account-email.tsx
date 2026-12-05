'use client'

import { type ReactNode, useCallback, useEffect, useState } from 'react'

import { useRouter } from 'next/navigation'

import { hasRecentSecurityProof } from '@/components/auth/security-api'
import { PasskeyConfirmation } from '@/components/profile/security/passkey-confirmation'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { apiRequest } from '@/lib/client/request'
import type { AccountEmailStatus } from '@/lib/email/eligibility'

import { useSecurityStatus } from '@/hooks/use-security-status'
import { useSignOut } from '@/hooks/use-sign-out'

type StatusRead = { status: AccountEmailStatus } | { error: string }

async function readEmailStatus(): Promise<StatusRead> {
  try {
    return {
      status: await apiRequest<AccountEmailStatus>('/api/auth/email/status'),
    }
  } catch (error) {
    return {
      error:
        error instanceof Error
          ? error.message
          : 'Unable to load your email status.',
    }
  }
}

export function useAccountEmailStatus() {
  const [status, setStatus] = useState<AccountEmailStatus | null>(null)
  const [error, setError] = useState('')
  // A failed read keeps the status last read and says why.
  const show = useCallback((read: StatusRead) => {
    if ('status' in read) {
      setStatus(read.status)
      setError('')
    } else {
      setError(read.error)
    }
  }, [])
  const refresh = useCallback(async () => show(await readEmailStatus()), [show])
  useEffect(() => {
    void readEmailStatus().then(show)
  }, [show])
  return { status, error, refresh }
}

const UPDATE_FAILED = 'Unable to update your email.'
/** Changes that may need a recent passkey first. */
const NEEDS_PROOF = new Set(['enroll', 'change'])
/** Changes that send a verification email, so another must wait. */
const STARTS_COOLDOWN = new Set(['enroll', 'resend'])

/**
 * Reads the security settings again before a change that may need a recent
 * passkey. Returns why the change must wait, or null when it can go ahead.
 */
async function recentProofProblem(
  refreshSecurity: ReturnType<typeof useSecurityStatus>['refetch']
) {
  const result = await refreshSecurity()
  if (result.error) throw result.error
  if (!result.data) throw new Error('Unable to refresh your security settings.')
  if (result.data.passkeyRequired && !hasRecentSecurityProof(result.data))
    return 'Confirm with a passkey again to continue. Your passkey confirmation lasts five minutes.'
  return null
}

function statusLine(status: AccountEmailStatus) {
  if (status.verified) return 'Email address verified.'
  if (status.required)
    return 'Verify your email address to keep using your account.'
  if (status.exempt)
    return 'Your account can continue without verification. Confirm your address to prove that you own it.'
  return 'Your email address has not been verified.'
}

export function AccountEmail({
  status,
  email,
  refresh,
  restricted = false,
}: {
  status: AccountEmailStatus
  email?: string | null
  refresh: () => Promise<void>
  restricted?: boolean
}) {
  const router = useRouter()
  const signOut = useSignOut()
  const { data: security, refetch: refreshSecurity } = useSecurityStatus()
  const [busy, setBusy] = useState(false)
  const [password, setPassword] = useState('')
  const [newEmail, setNewEmail] = useState('')
  const [message, setMessage] = useState('')
  const [error, setError] = useState('')
  const [changeOpen, setChangeOpen] = useState(false)
  const [cooldown, setCooldown] = useState(0)
  const passkeyRequired = security?.passkeyRequired === true
  const needsPasskey =
    security?.passkeyRequired === true && !hasRecentSecurityProof(security)
  const requiresPassword = status.requiresPassword && !passkeyRequired

  const passkeyConfirmation = (
    <PasskeyStep
      needsPasskey={needsPasskey}
      passkeyRequired={passkeyRequired}
      busy={busy}
      onBusyChange={setBusy}
      onConfirmed={async () => {
        const result = await refreshSecurity()
        if (result.error) throw result.error
        setError('')
      }}
    />
  )

  useEffect(() => {
    if (!cooldown) return
    const timer = setTimeout(
      () => setCooldown((seconds) => Math.max(0, seconds - 1)),
      1000
    )
    return () => clearTimeout(timer)
  }, [cooldown])

  async function send(path: string, body: unknown) {
    const result = await apiRequest<{ message: string }>(
      `/api/auth/email/${path}`,
      { body }
    )
    setMessage(result.message)
    setPassword('')
    if (STARTS_COOLDOWN.has(path)) setCooldown(status.resendSeconds)
    await refresh()
    router.refresh()
  }

  const action = async (path: string, body: unknown) => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const problem = NEEDS_PROOF.has(path)
        ? await recentProofProblem(refreshSecurity)
        : null
      if (problem) setError(problem)
      else await send(path, body)
    } catch (error) {
      setError(error instanceof Error ? error.message : UPDATE_FAILED)
    }
    setBusy(false)
  }

  if (!status.enabled) return null
  return (
    <div className="space-y-4 rounded-lg border p-4">
      <div className="space-y-1">
        <h3 className="font-medium">Email address</h3>
        {email && <p className="break-all text-sm">{email}</p>}
        <p className="text-sm text-muted-foreground">{statusLine(status)}</p>
      </div>
      {status.verifyBy && <VerifyBy date={status.verifyBy} />}
      {!status.verified && status.canEnroll && !status.canResend && (
        <EnrollForm
          busy={busy}
          passkeyRequired={passkeyRequired}
          requiresPassword={requiresPassword}
          password={password}
          onPasswordChange={setPassword}
          passkeyConfirmation={passkeyConfirmation}
          onSubmit={() => void action('enroll', { password })}
        />
      )}
      {!status.verified && status.canResend && (
        <ResendVerification
          busy={busy}
          cooldown={cooldown}
          onResend={() => void action('resend', {})}
        />
      )}
      <ChangeEmail
        status={status}
        busy={busy}
        changeOpen={changeOpen}
        onToggle={() => {
          setChangeOpen(!changeOpen)
          setPassword('')
        }}
        newEmail={newEmail}
        onNewEmailChange={setNewEmail}
        requiresPassword={requiresPassword}
        password={password}
        onPasswordChange={setPassword}
        passkeyConfirmation={passkeyConfirmation}
        onCancelPending={() => void action('cancel-change', {})}
        onSubmit={() => void action('change', { email: newEmail, password })}
      />
      <div aria-live="polite" className="space-y-2">
        {message && <p className="text-sm">{message}</p>}
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
      </div>
      {restricted && (
        <div className="flex flex-wrap gap-3">
          <Button
            type="button"
            variant="outline"
            disabled={busy}
            onClick={async () => {
              await refresh()
              router.refresh()
              router.push('/dashboard')
            }}
          >
            I have verified my email
          </Button>
          <Button type="button" variant="ghost" onClick={signOut}>
            Sign out
          </Button>
        </div>
      )}
    </div>
  )
}

/** A pending change, or the way to start one. */
function ChangeEmail({
  status,
  busy,
  changeOpen,
  onToggle,
  newEmail,
  onNewEmailChange,
  requiresPassword,
  password,
  onPasswordChange,
  passkeyConfirmation,
  onCancelPending,
  onSubmit,
}: {
  status: AccountEmailStatus
  busy: boolean
  changeOpen: boolean
  onToggle: () => void
  newEmail: string
  onNewEmailChange: (email: string) => void
  requiresPassword: boolean
  password: string
  onPasswordChange: (password: string) => void
  passkeyConfirmation: ReactNode
  onCancelPending: () => void
  onSubmit: () => void
}) {
  const canChange = status.canRequestChange && !status.pendingEmail
  return (
    <>
      {status.pendingEmail && (
        <PendingChange
          pendingEmail={status.pendingEmail}
          requiresOldEmail={status.requiresOldEmail}
          busy={busy}
          onCancel={onCancelPending}
        />
      )}
      {status.canChangeEmail && !status.canRequestChange && (
        <p className="text-sm text-muted-foreground">
          This instance requires your current address to be verified before it
          can be changed. Contact your administrator if you cannot access that
          inbox.
        </p>
      )}
      {canChange && (
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onToggle}
        >
          {changeOpen ? 'Cancel' : 'Change email address'}
        </Button>
      )}
      {changeOpen && canChange && (
        <ChangeForm
          busy={busy}
          newEmail={newEmail}
          onNewEmailChange={onNewEmailChange}
          requiresPassword={requiresPassword}
          requiresOldEmail={status.requiresOldEmail}
          password={password}
          onPasswordChange={onPasswordChange}
          passkeyConfirmation={passkeyConfirmation}
          onSubmit={onSubmit}
        />
      )}
    </>
  )
}

/** A passkey confirmation while one is due, or a note that a recent one counts. */
function PasskeyStep({
  needsPasskey,
  passkeyRequired,
  busy,
  onBusyChange,
  onConfirmed,
}: {
  needsPasskey: boolean
  passkeyRequired: boolean
  busy: boolean
  onBusyChange: (busy: boolean) => void
  onConfirmed: () => Promise<void>
}) {
  if (needsPasskey)
    return (
      <PasskeyConfirmation
        busy={busy}
        onBusyChange={onBusyChange}
        onConfirmed={onConfirmed}
      />
    )
  if (passkeyRequired)
    return (
      <p className="text-sm text-muted-foreground">
        Your recent passkey or passkey recovery sign-in confirms your identity
        for this change.
      </p>
    )
  return null
}

/** The deadline, in the reader's own time zone. */
function VerifyBy({ date }: { date: string }) {
  return (
    <p className="text-sm text-muted-foreground">
      {/* react-doctor-disable-next-line react-doctor/no-locale-format-in-render -- the status is fetched in the browser, so this never renders on the server */}
      Verify by {new Date(date).toLocaleString()} to keep access to your
      account.
    </p>
  )
}

function EnrollForm({
  busy,
  passkeyRequired,
  requiresPassword,
  password,
  onPasswordChange,
  passkeyConfirmation,
  onSubmit,
}: {
  busy: boolean
  passkeyRequired: boolean
  requiresPassword: boolean
  password: string
  onPasswordChange: (password: string) => void
  passkeyConfirmation: ReactNode
  onSubmit: () => void
}) {
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <p className="text-sm text-muted-foreground">
        {passkeyRequired
          ? 'Confirm your identity with a recent passkey or passkey recovery sign-in. We will send a link to verify that you own this address.'
          : requiresPassword
            ? 'Confirm your current password. We will send a link to verify that you own this address.'
            : 'Confirm this address with an email link. You may need to sign in with SSO again if your last sign-in was more than a few minutes ago.'}
      </p>
      {requiresPassword && (
        <>
          <Label htmlFor="email-enroll-password">Current password</Label>
          <Input
            id="email-enroll-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => onPasswordChange(event.target.value)}
            required
            disabled={busy}
          />
        </>
      )}
      {passkeyConfirmation}
      <Button type="submit" disabled={busy}>
        {busy ? 'Sending…' : 'Verify my email'}
      </Button>
    </form>
  )
}

function ResendVerification({
  busy,
  cooldown,
  onResend,
}: {
  busy: boolean
  cooldown: number
  onResend: () => void
}) {
  return (
    <div className="space-y-3">
      <p className="text-sm text-muted-foreground">
        Check your inbox and spam folder. Allow a little time for delivery
        before requesting another email.
      </p>
      <Button
        type="button"
        variant="outline"
        disabled={busy || cooldown > 0}
        onClick={onResend}
      >
        {busy
          ? 'Sending…'
          : cooldown > 0
            ? `Resend available in ${cooldown}s`
            : 'Resend verification email'}
      </Button>
    </div>
  )
}

function PendingChange({
  pendingEmail,
  requiresOldEmail,
  busy,
  onCancel,
}: {
  pendingEmail: string
  requiresOldEmail: boolean
  busy: boolean
  onCancel: () => void
}) {
  return (
    <div className="space-y-2 rounded-md bg-muted/30 p-3">
      <p className="text-sm">
        Waiting for confirmation of{' '}
        <span className="font-medium break-all">{pendingEmail}</span>. Your
        current email stays active until the change is approved.
      </p>
      {requiresOldEmail && (
        <p className="text-sm text-muted-foreground">
          Check both your current and new inboxes for confirmation links.
        </p>
      )}
      <Button
        type="button"
        size="sm"
        variant="outline"
        disabled={busy}
        onClick={onCancel}
      >
        Cancel pending change
      </Button>
    </div>
  )
}

function ChangeForm({
  busy,
  newEmail,
  onNewEmailChange,
  requiresPassword,
  requiresOldEmail,
  password,
  onPasswordChange,
  passkeyConfirmation,
  onSubmit,
}: {
  busy: boolean
  newEmail: string
  onNewEmailChange: (email: string) => void
  requiresPassword: boolean
  requiresOldEmail: boolean
  password: string
  onPasswordChange: (password: string) => void
  passkeyConfirmation: ReactNode
  onSubmit: () => void
}) {
  return (
    <form
      className="space-y-3"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="email-new-address">New email address</Label>
        <Input
          id="email-new-address"
          type="email"
          autoComplete="email"
          value={newEmail}
          onChange={(event) => onNewEmailChange(event.target.value)}
          required
          disabled={busy}
        />
      </div>
      {requiresPassword && (
        <div className="space-y-2">
          <Label htmlFor="email-change-password">Current password</Label>
          <Input
            id="email-change-password"
            type="password"
            autoComplete="current-password"
            value={password}
            onChange={(event) => onPasswordChange(event.target.value)}
            required
            disabled={busy}
          />
        </div>
      )}
      {passkeyConfirmation}
      <p className="text-sm text-muted-foreground">
        {requiresOldEmail
          ? 'We will send approval links to your current and new addresses.'
          : 'Your current email remains active until you confirm the new address.'}
      </p>
      <Button type="submit" disabled={busy}>
        {busy ? 'Sending…' : 'Send confirmation'}
      </Button>
    </form>
  )
}
