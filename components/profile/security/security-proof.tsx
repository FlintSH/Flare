'use client'

import { useState } from 'react'

import {
  type SecurityStatus,
  hasRecentSecurityProof,
  recentSecurityProofName,
} from '@/components/auth/security-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { signIn } from '@/lib/auth/client'
import {
  RECOVERY_CODE_INPUT_LENGTH,
  TOTP_CODE_PATTERN,
  TOTP_DIGITS,
  TOTP_PLACEHOLDER,
} from '@/lib/auth/security/policy'
import { SSO_START_FAILED } from '@/lib/auth/sign-in'

import { useToast } from '@/hooks/use-toast'

import { PasskeyConfirmation } from './passkey-confirmation'

export function SecurityProof({
  status,
  busy,
  requirePasskey = false,
  onConfirmed,
  onBusyChange,
}: {
  status: SecurityStatus
  busy: boolean
  requirePasskey?: boolean
  onConfirmed: () => Promise<void>
  onBusyChange: (busy: boolean) => void
}) {
  const recent = requirePasskey
    ? status.canUseRecentPasskey
    : hasRecentSecurityProof(status) ||
      (!status.passkeyRequired && !status.hasPassword && status.canUseRecentSso)

  if (recent) return <RecentProof status={status} />

  if (requirePasskey || status.passkeyRequired) {
    return (
      <PasskeyConfirmation
        busy={busy}
        onConfirmed={onConfirmed}
        onBusyChange={onBusyChange}
        allowRecovery={!requirePasskey && status.passkeyRequired}
      />
    )
  }

  if (!status.hasPassword) return <SsoProof busy={busy} />

  return (
    <PasswordProof twoFactorEnabled={status.twoFactorEnabled} busy={busy} />
  )
}

function RecentProof({ status }: { status: SecurityStatus }) {
  return (
    <p className="rounded-xl border bg-muted/30 p-3 text-sm text-muted-foreground">
      Your recent{' '}
      {hasRecentSecurityProof(status) ? recentSecurityProofName(status) : 'SSO'}{' '}
      sign-in confirms your identity for five minutes.
    </p>
  )
}

function SsoProof({ busy }: { busy: boolean }) {
  const { toast } = useToast()
  return (
    <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
      <p className="text-sm text-muted-foreground">
        Sign in with SSO again, then return here to finish.
      </p>
      <Button
        type="button"
        variant="outline"
        disabled={busy}
        onClick={() =>
          signIn('oidc', {
            callbackUrl: '/dashboard/profile#sign-in-security',
          }).catch(() =>
            toast({ title: SSO_START_FAILED, variant: 'destructive' })
          )
        }
      >
        Confirm with SSO
      </Button>
    </div>
  )
}

/** The fields sit directly in the dialog's form, without a box of their own. */
function PasswordProof({
  twoFactorEnabled,
  busy,
}: {
  twoFactorEnabled: boolean
  busy: boolean
}) {
  const [useRecoveryCode, setUseRecoveryCode] = useState(false)
  return (
    <div className="space-y-4">
      <div className="space-y-2">
        <Label htmlFor="proof-password">Current password</Label>
        <Input
          id="proof-password"
          name="proof-password"
          type="password"
          autoComplete="current-password"
          data-sensitive="true"
          required
          disabled={busy}
        />
      </div>
      {twoFactorEnabled && (
        <div className="space-y-2">
          <Label htmlFor="proof-code">
            {useRecoveryCode ? 'Recovery code' : 'Authenticator code'}
          </Label>
          <Input
            key={String(useRecoveryCode)}
            id="proof-code"
            name="proof-code"
            inputMode={useRecoveryCode ? 'text' : 'numeric'}
            autoComplete="one-time-code"
            autoCapitalize="none"
            spellCheck={false}
            data-sensitive="true"
            placeholder={useRecoveryCode ? undefined : TOTP_PLACEHOLDER}
            pattern={useRecoveryCode ? undefined : TOTP_CODE_PATTERN}
            maxLength={
              useRecoveryCode ? RECOVERY_CODE_INPUT_LENGTH : TOTP_DIGITS
            }
            required
            disabled={busy}
          />
          <Button
            type="button"
            variant="link"
            className="h-auto p-0 text-xs"
            disabled={busy}
            onClick={() => setUseRecoveryCode(!useRecoveryCode)}
          >
            {useRecoveryCode
              ? 'Use an authenticator code'
              : 'Use a recovery code'}
          </Button>
        </div>
      )}
    </div>
  )
}
