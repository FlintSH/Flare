'use client'

import { type ReactNode, useState } from 'react'

import { Loader2, Trash2 } from 'lucide-react'

import { destructiveActionClassName } from '@/components/shared/form-styles'
import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
  AlertDialogTrigger,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'

import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'
import { apiRequest } from '@/lib/client/request'

import { useSignOut } from '@/hooks/use-sign-out'

export function ProfileDeleteAccount({ canExport }: { canExport: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState<ReactNode>('')
  const [open, setOpen] = useState(false)
  const signOut = useSignOut({
    onError: () =>
      setError(
        // Not a reload: SSO auto-login could provision the account again.
        <>
          Your account was deleted, but Flare couldn’t sign you out.{' '}
          <a
            href={LOCAL_SIGN_IN_PATH}
            className="whitespace-nowrap underline underline-offset-4"
          >
            Go to sign-in
          </a>
        </>
      ),
  })

  async function removeAccount() {
    setBusy(true)
    setError('')
    try {
      await apiRequest('/api/profile', {
        method: 'DELETE',
        fallback: 'Couldn’t delete your account. Try again.',
      })
      await signOut()
    } catch (cause) {
      setError(
        cause instanceof Error
          ? cause.message
          : 'Couldn’t delete your account. Try again.'
      )
    }
    setBusy(false)
  }

  return (
    <AlertDialog open={open} onOpenChange={(value) => !busy && setOpen(value)}>
      <AlertDialogTrigger asChild>
        <Button variant="destructive" className="w-full sm:w-auto">
          <Trash2 className="h-4 w-4" />
          Delete account
        </Button>
      </AlertDialogTrigger>
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>Delete your account?</AlertDialogTitle>
          <AlertDialogDescription>
            Your account, files and links will be deleted permanently.
            {canExport && ' Export what you need first.'}
          </AlertDialogDescription>
        </AlertDialogHeader>
        {error && (
          <p role="alert" className="text-sm text-destructive">
            {error}
          </p>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel disabled={busy}>Keep account</AlertDialogCancel>
          <AlertDialogAction
            disabled={busy}
            onClick={(event) => {
              event.preventDefault()
              void removeAccount()
            }}
            className={destructiveActionClassName}
          >
            {busy && <Loader2 className="h-4 w-4 animate-spin" />}
            {busy ? 'Deleting account…' : 'Delete account permanently'}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
