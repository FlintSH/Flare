'use client'

import { useState } from 'react'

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

import { apiRequest } from '@/lib/client/request'

import { useSignOut } from '@/hooks/use-sign-out'

export function ProfileDeleteAccount({ canExport }: { canExport: boolean }) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [open, setOpen] = useState(false)
  const failed = (cause: unknown) =>
    setError(
      cause instanceof Error
        ? cause.message
        : 'Couldn’t delete your account. Try again.'
    )
  const signOut = useSignOut({ onError: failed })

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
      failed(cause)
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
