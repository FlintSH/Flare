'use client'

import { useRef, useState } from 'react'

import { ProfileSecurityProps } from '@/types/components/profile'

import {
  hasRecentSecurityProof,
  recentSecurityProofName,
} from '@/components/auth/security-api'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { RECOVERY_CODE_INPUT_LENGTH } from '@/lib/auth/security/policy'
import { updateProfile } from '@/lib/client/profile'
import { ACCOUNT_PASSWORD_MIN_LENGTH } from '@/lib/users/account-rules'

import { useSecurityStatus } from '@/hooks/use-security-status'
import { useSignOut } from '@/hooks/use-sign-out'
import { useToast } from '@/hooks/use-toast'

import { checkIdentityProof } from './identity-proof'
import { PasskeyConfirmation } from './passkey-confirmation'

export function ProfileSecurity({ onUpdate }: ProfileSecurityProps) {
  const [isLoading, setIsLoading] = useState(false)
  const [proofNotice, setProofNotice] = useState<string | null>(null)
  // Update password waits until the form has something in it, like every
  // save on these tabs.
  const [hasInput, setHasInput] = useState(false)
  const { toast } = useToast()
  const { data: security, refetch: refreshSecurity } = useSecurityStatus()
  const recentProof = security && hasRecentSecurityProof(security)

  const currentPasswordRef = useRef<HTMLInputElement>(null)
  const newPasswordRef = useRef<HTMLInputElement>(null)
  const confirmPasswordRef = useRef<HTMLInputElement>(null)
  const securityCodeRef = useRef<HTMLInputElement>(null)

  const changeFailed = (error: unknown, mutationStarted: boolean) => {
    if (mutationStarted) void refreshSecurity()
    toast({
      title: 'Couldn’t update password',
      description: error instanceof Error ? error.message : 'Try again.',
      variant: 'destructive',
    })
  }
  const signOut = useSignOut({
    onError: () =>
      toast({
        title: 'Password updated',
        description:
          'Flare couldn’t sign you out. Reload the page to sign in again.',
      }),
  })

  /** Changes the password; `stage` records once the change has reached the server. */
  async function changePassword(stage: { mutationStarted: boolean }) {
    const proof = {
      currentPassword: currentPasswordRef.current?.value,
      securityCode: securityCodeRef.current?.value || undefined,
    }
    const requirement = await checkIdentityProof(
      refreshSecurity,
      { password: proof.currentPassword, code: proof.securityCode },
      { passwordChange: true }
    )
    if (requirement) {
      setProofNotice(requirement)
      return
    }
    stage.mutationStarted = true
    await updateProfile(
      { ...proof, newPassword: newPasswordRef.current?.value },
      'Try again.'
    )

    onUpdate()

    toast({
      title: 'Password updated',
      description: security?.passkeyRequired
        ? 'Sign in again with a passkey or a passkey recovery code.'
        : 'Sign in again with your new password.',
    })

    if (currentPasswordRef.current) currentPasswordRef.current.value = ''
    if (newPasswordRef.current) newPasswordRef.current.value = ''
    if (confirmPasswordRef.current) confirmPasswordRef.current.value = ''
    if (securityCodeRef.current) securityCodeRef.current.value = ''
    setHasInput(false)
    await signOut()
  }

  const handlePasswordChange = async (e: React.FormEvent) => {
    e.preventDefault()
    if (newPasswordRef.current?.value !== confirmPasswordRef.current?.value) {
      toast({
        title: 'New passwords don’t match',
        variant: 'destructive',
      })
      return
    }

    setIsLoading(true)
    setProofNotice(null)
    const stage = { mutationStarted: false }
    try {
      await changePassword(stage)
    } catch (error) {
      changeFailed(error, stage.mutationStarted)
    }
    setIsLoading(false)
  }

  return (
    <div className="space-y-6">
      <form
        onSubmit={handlePasswordChange}
        onChange={() =>
          setHasInput(
            [currentPasswordRef, newPasswordRef, confirmPasswordRef].some(
              (field) => Boolean(field.current?.value)
            )
          )
        }
        className="space-y-4"
      >
        {proofNotice && (
          <p role="alert" className="rounded-xl border bg-muted/30 p-3 text-sm">
            {proofNotice}
          </p>
        )}
        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="current-password">Current password</Label>
            <Input
              id="current-password"
              type="password"
              ref={currentPasswordRef}
              autoComplete="current-password"
              required
              disabled={isLoading}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="new-password">New password</Label>
            <Input
              id="new-password"
              type="password"
              ref={newPasswordRef}
              autoComplete="new-password"
              minLength={ACCOUNT_PASSWORD_MIN_LENGTH}
              required
              disabled={isLoading}
            />
          </div>

          <div className="space-y-2">
            <Label htmlFor="confirm-password">Confirm new password</Label>
            <Input
              id="confirm-password"
              type="password"
              ref={confirmPasswordRef}
              autoComplete="new-password"
              minLength={ACCOUNT_PASSWORD_MIN_LENGTH}
              required
              disabled={isLoading}
            />
          </div>
          {(security?.twoFactorEnabled || security?.passkeyRequired) &&
            recentProof && (
              <p className="text-sm text-muted-foreground">
                Your recent {recentSecurityProofName(security)} sign-in counts
                as your second factor.
              </p>
            )}
          {security?.passkeyRequired && !recentProof && (
            <PasskeyConfirmation
              busy={isLoading}
              onBusyChange={setIsLoading}
              onConfirmed={async () => {
                const result = await refreshSecurity()
                if (result.error) throw result.error
                setProofNotice(null)
              }}
            />
          )}
          {security?.twoFactorEnabled &&
            !security.passkeyRequired &&
            !recentProof && (
              <div className="space-y-2">
                <Label htmlFor="password-security-code">
                  Authenticator or recovery code
                </Label>
                <Input
                  id="password-security-code"
                  ref={securityCodeRef}
                  autoComplete="one-time-code"
                  autoCapitalize="none"
                  spellCheck={false}
                  maxLength={RECOVERY_CODE_INPUT_LENGTH}
                  required
                  disabled={isLoading}
                  data-sensitive="true"
                />
              </div>
            )}
        </div>

        <div className="flex justify-end">
          <Button
            type="submit"
            className="w-full sm:w-auto"
            disabled={isLoading || !hasInput}
          >
            {isLoading ? 'Updating…' : 'Update password'}
          </Button>
        </div>
      </form>
    </div>
  )
}
