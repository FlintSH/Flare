'use client'

import { type RefObject, useRef, useState } from 'react'

import { ProfileAccountProps } from '@/types/components/profile'

import {
  type SecurityStatus,
  hasRecentSecurityProof,
  recentSecurityProofName,
} from '@/components/auth/security-api'
import {
  AccountEmail,
  useAccountEmailStatus,
} from '@/components/email/account-email'
import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { signIn, useSession } from '@/lib/auth/client'
import { RECOVERY_CODE_INPUT_LENGTH } from '@/lib/auth/security/policy'
import { SSO_START_FAILED } from '@/lib/auth/sign-in'
import { updateProfile } from '@/lib/client/profile'
import { apiRequest } from '@/lib/client/request'
import { AVATAR_ACCEPT, avatarProblem } from '@/lib/storage/avatar-policy'
import { ACCOUNT_NAME_MIN_LENGTH } from '@/lib/users/account-rules'

import { useSecurityStatus } from '@/hooks/use-security-status'
import { useSignOut } from '@/hooks/use-sign-out'
import { useToast } from '@/hooks/use-toast'

import { checkIdentityProof } from '../security/identity-proof'
import { PasskeyConfirmation } from '../security/passkey-confirmation'

/** Uploads a new avatar; the session and profile still need reading again. */
async function uploadAvatar(file: File) {
  const formData = new FormData()
  formData.append('file', file)
  await apiRequest('/api/profile/avatar', {
    body: formData,
    fallback: 'Try again.',
  })
}

export function ProfileAccount({ user, onUpdate }: ProfileAccountProps) {
  const { update: updateSession } = useSession()
  const [isLoading, setIsLoading] = useState(false)
  const { toast } = useToast()
  const { status: emailStatus, refresh: refreshEmail } = useAccountEmailStatus()
  const { data: security, refetch: refreshSecurity } = useSecurityStatus()
  const recentProof = !!security && hasRecentSecurityProof(security)
  const [emailChanged, setEmailChanged] = useState(false)
  // Save changes waits for an edit, like every save on these tabs. The
  // saved name is the baseline until the refreshed profile arrives.
  const savedName = useRef(user.name || '')
  const [nameChanged, setNameChanged] = useState(false)
  const [proofNotice, setProofNotice] = useState<string | null>(null)

  const nameRef = useRef<HTMLInputElement>(null)
  const emailRef = useRef<HTMLInputElement>(null)
  const fileInputRef = useRef<HTMLInputElement>(null)
  const emailPasswordRef = useRef<HTMLInputElement>(null)
  const emailSecurityCodeRef = useRef<HTMLInputElement>(null)

  const triggerAvatarUpload = () => {
    fileInputRef.current?.click()
  }

  const handleAvatarUpload = async (e: React.ChangeEvent<HTMLInputElement>) => {
    if (!e.target.files?.length) return
    const problem = avatarProblem(e.target.files[0])
    if (problem) {
      toast({
        title: problem.title,
        description: problem.message,
        variant: 'destructive',
      })
      e.target.value = ''
      return
    }
    setIsLoading(true)
    try {
      await uploadAvatar(e.target.files[0])

      await updateSession()

      onUpdate()

      toast({
        title: 'Avatar updated',
      })
    } catch (error) {
      console.error('Avatar upload error:', error)
      toast({
        title: 'Couldn’t update avatar',
        description: error instanceof Error ? error.message : 'Try again.',
        variant: 'destructive',
      })
    }
    setIsLoading(false)
    if (fileInputRef.current) {
      fileInputRef.current.value = ''
    }
  }

  const saveFailed = (error: unknown, mutationStarted: boolean) => {
    if (mutationStarted) void refreshSecurity()
    toast({
      title: 'Couldn’t save profile',
      description: error instanceof Error ? error.message : 'Try again.',
      variant: 'destructive',
    })
  }
  const signOut = useSignOut({
    onError: () =>
      toast({
        title: 'Email updated',
        description:
          'Flare couldn’t sign you out. Reload the page to sign in again.',
      }),
  })

  /** Saves the form; `stage` records once the change has reached the server. */
  async function saveProfile(stage: { mutationStarted: boolean }) {
    const changesEmail = !emailStatus?.enabled && emailChanged
    const proof = {
      currentPassword: emailPasswordRef.current?.value || undefined,
      securityCode: emailSecurityCodeRef.current?.value || undefined,
    }
    if (changesEmail) {
      const requirement = await checkIdentityProof(refreshSecurity, {
        password: proof.currentPassword,
        code: proof.securityCode,
      })
      if (requirement) {
        setProofNotice(requirement)
        return
      }
    }
    stage.mutationStarted = true
    const saved = await updateProfile(
      {
        name: nameRef.current?.value,
        ...(emailStatus?.enabled ? {} : { email: emailRef.current?.value }),
        ...(changesEmail ? proof : {}),
      },
      'Try again.'
    )

    if (changesEmail) {
      toast({
        title: 'Email updated',
        description: 'Sign in again with your new email address.',
      })
      await signOut()
      return
    }

    await updateSession()

    onUpdate()

    savedName.current = saved.name ?? ''
    setNameChanged(false)
    setEmailChanged(false)
    if (emailPasswordRef.current) emailPasswordRef.current.value = ''
    if (emailSecurityCodeRef.current) emailSecurityCodeRef.current.value = ''

    toast({
      title: 'Profile saved',
    })
  }

  const handleProfileUpdate = async (e: React.FormEvent) => {
    e.preventDefault()
    setIsLoading(true)
    setProofNotice(null)
    const stage = { mutationStarted: false }
    try {
      await saveProfile(stage)
    } catch (error) {
      saveFailed(error, stage.mutationStarted)
    }
    setIsLoading(false)
  }

  return (
    <>
      <div className="flex flex-col sm:flex-row gap-6">
        <AvatarPicker
          user={user}
          isLoading={isLoading}
          fileInputRef={fileInputRef}
          onPick={triggerAvatarUpload}
          onChange={handleAvatarUpload}
        />

        <div className="min-w-0 flex-1">
          <form
            onSubmit={handleProfileUpdate}
            className="flex flex-col justify-center h-full space-y-4"
          >
            {proofNotice && (
              <p
                role="alert"
                className="rounded-xl border bg-muted/30 p-3 text-sm"
              >
                {proofNotice}
              </p>
            )}
            <div className="space-y-4">
              <div className="space-y-2">
                <Label htmlFor="username">Username</Label>
                <Input
                  id="username"
                  ref={nameRef}
                  defaultValue={user.name || ''}
                  minLength={ACCOUNT_NAME_MIN_LENGTH}
                  autoComplete="username"
                  required
                  disabled={isLoading}
                  onChange={(event) =>
                    setNameChanged(event.target.value !== savedName.current)
                  }
                />
              </div>

              {!emailStatus?.enabled && (
                <div className="space-y-2">
                  <Label htmlFor="email">Email</Label>
                  <Input
                    id="email"
                    type="email"
                    ref={emailRef}
                    defaultValue={user.email || ''}
                    autoComplete="email"
                    required
                    disabled={isLoading}
                    onChange={(event) =>
                      setEmailChanged(event.target.value !== user.email)
                    }
                  />
                </div>
              )}
              {!emailStatus?.enabled && emailChanged && (
                <EmailChangeProof
                  security={security}
                  recentProof={recentProof}
                  isLoading={isLoading}
                  emailPasswordRef={emailPasswordRef}
                  emailSecurityCodeRef={emailSecurityCodeRef}
                  onBusyChange={setIsLoading}
                  onPasskeyConfirmed={async () => {
                    const result = await refreshSecurity()
                    if (result.error) throw result.error
                    setProofNotice(null)
                  }}
                />
              )}
            </div>

            <div className="flex justify-end">
              <Button
                type="submit"
                className="w-full sm:w-auto"
                disabled={isLoading || (!nameChanged && !emailChanged)}
              >
                {isLoading ? 'Saving…' : 'Save changes'}
              </Button>
            </div>
          </form>
        </div>
      </div>

      {emailStatus?.enabled && (
        <div className="mt-6">
          <AccountEmail
            status={emailStatus}
            email={user.email}
            refresh={refreshEmail}
          />
        </div>
      )}
    </>
  )
}

function AvatarPicker({
  user,
  isLoading,
  fileInputRef,
  onPick,
  onChange,
}: {
  user: ProfileAccountProps['user']
  isLoading: boolean
  fileInputRef: RefObject<HTMLInputElement | null>
  onPick: () => void
  onChange: (event: React.ChangeEvent<HTMLInputElement>) => void
}) {
  return (
    <div className="flex flex-col items-center">
      <Avatar className="h-24 w-24">
        <AvatarImage
          src={user.image || undefined}
          alt={user.name || 'User avatar'}
          className="object-cover"
        />
        <AvatarFallback>{user.name?.[0]?.toUpperCase() || 'U'}</AvatarFallback>
      </Avatar>
      <Button
        type="button"
        variant="outline"
        onClick={onPick}
        disabled={isLoading}
        className="mt-4 w-full"
      >
        {isLoading ? 'Uploading…' : 'Change avatar'}
      </Button>
      <Input
        ref={fileInputRef}
        type="file"
        accept={AVATAR_ACCEPT}
        className="hidden"
        onChange={onChange}
      />
    </div>
  )
}

/** What changing the sign-in email asks for first, as the account's security allows. */
function EmailChangeProof({
  security,
  recentProof,
  isLoading,
  emailPasswordRef,
  emailSecurityCodeRef,
  onBusyChange,
  onPasskeyConfirmed,
}: {
  security?: SecurityStatus
  recentProof: boolean
  isLoading: boolean
  emailPasswordRef: RefObject<HTMLInputElement | null>
  emailSecurityCodeRef: RefObject<HTMLInputElement | null>
  onBusyChange: (busy: boolean) => void
  onPasskeyConfirmed: () => Promise<void>
}) {
  const { toast } = useToast()
  return (
    <>
      {!recentProof && !security?.passkeyRequired && security?.hasPassword && (
        <>
          <div className="space-y-2">
            <Label htmlFor="email-current-password">Current password</Label>
            <Input
              id="email-current-password"
              ref={emailPasswordRef}
              type="password"
              autoComplete="current-password"
              required
              disabled={isLoading}
              data-sensitive="true"
            />
            <p className="text-xs text-muted-foreground">
              Required to change your email.
            </p>
          </div>
          {security.twoFactorEnabled && (
            <div className="space-y-2">
              <Label htmlFor="email-security-code">
                Authenticator or recovery code
              </Label>
              <Input
                id="email-security-code"
                ref={emailSecurityCodeRef}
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
        </>
      )}
      {security &&
        !security.passkeyRequired &&
        !security.hasPassword &&
        !recentProof &&
        !security.canUseRecentSso && (
          <div className="space-y-3 rounded-xl border bg-muted/30 p-4">
            <p className="text-sm text-muted-foreground">
              Sign in with SSO again, then return here to change your email.
            </p>
            <Button
              type="button"
              variant="outline"
              disabled={isLoading}
              onClick={() =>
                signIn('oidc', { callbackUrl: '/dashboard/profile' }).catch(
                  () =>
                    toast({ title: SSO_START_FAILED, variant: 'destructive' })
                )
              }
            >
              Confirm with SSO
            </Button>
          </div>
        )}
      {security?.passkeyRequired && !recentProof && (
        <PasskeyConfirmation
          busy={isLoading}
          onBusyChange={onBusyChange}
          onConfirmed={onPasskeyConfirmed}
        />
      )}
      {security && recentProof && (
        <p className="text-sm text-muted-foreground">
          Your recent {recentSecurityProofName(security)} sign-in confirms this
          email change.
        </p>
      )}
    </>
  )
}
