import { useState } from 'react'

import { useQuery } from '@tanstack/react-query'

import { Button } from '@/components/ui/button'

import { apiRequest } from '@/lib/client/request'
import type { UserEmailStatus } from '@/lib/email/eligibility'

import { useAccountQuery } from '@/hooks/use-account-query'

import { fetchEmailCapabilities } from './api'

export function UserEmailControls({ userId }: { userId: string }) {
  const path = `/api/users/${encodeURIComponent(userId)}/email`
  const { data: capabilities } = useQuery({
    queryKey: ['email-capabilities'],
    queryFn: fetchEmailCapabilities,
    staleTime: 0,
  })
  const enabled = capabilities?.enabled === true
  const {
    data: status,
    error: loadError,
    refetch,
  } = useAccountQuery<UserEmailStatus>('user-email', path, { enabled })
  const [busy, setBusy] = useState(false)
  const [actionError, setError] = useState('')
  const [message, setMessage] = useState('')
  const error =
    actionError || (loadError ? 'Couldn’t load email controls.' : '')
  const action = async (value: 'exempt' | 'require' | 'resend') => {
    setBusy(true)
    setError('')
    setMessage('')
    try {
      const result = await apiRequest<{ message: string }>(path, {
        body: { action: value },
      })
      setMessage(result.message)
      await refetch()
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Couldn’t update email policy.'
      )
    }
    setBusy(false)
  }
  if (!enabled) return null
  return (
    <div className="space-y-3 rounded-lg border p-4">
      <h3 className="font-medium text-sm">Email verification</h3>
      {status ? (
        <EmailStatusControls
          status={status}
          busy={busy}
          onAction={(value) => void action(value)}
        />
      ) : (
        !error && (
          <p className="text-sm text-muted-foreground">Loading email status…</p>
        )
      )}
      <div aria-live="polite">
        {error && (
          <p className="text-sm text-destructive" role="alert">
            {error}
          </p>
        )}
        {message && <p className="text-sm">{message}</p>}
      </div>
    </div>
  )
}

function EmailStatusControls({
  status,
  busy,
  onAction,
}: {
  status: UserEmailStatus
  busy: boolean
  onAction: (value: 'exempt' | 'require' | 'resend') => void
}) {
  return (
    <>
      <p className="text-sm text-muted-foreground">
        {status.verified ? 'Address verified.' : 'Address not verified.'}{' '}
        {status.exempt
          ? 'Verification exemption active.'
          : status.required
            ? 'Verification is required.'
            : 'Uses the instance policy.'}
      </p>
      {status.pendingEmail && (
        <p className="text-sm break-all">
          Pending change: {status.pendingEmail}
        </p>
      )}
      <div className="flex flex-wrap gap-2">
        <Button
          type="button"
          size="sm"
          variant="outline"
          disabled={busy}
          onClick={() => onAction(status.exempt ? 'require' : 'exempt')}
        >
          {status.exempt ? 'Follow instance policy' : 'Exempt from requirement'}
        </Button>
        {status.canResend && (
          <Button
            type="button"
            size="sm"
            variant="outline"
            disabled={busy}
            onClick={() => onAction('resend')}
          >
            Send verification
          </Button>
        )}
      </div>
      <p className="text-xs text-muted-foreground">
        Exempting an account preserves access without verifying its address.
        Users with older, unconfirmed addresses must enroll from their own
        profile before using email recovery.
      </p>
    </>
  )
}
