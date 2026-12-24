'use client'

import { useState } from 'react'

import { Trash2 } from 'lucide-react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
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
    <ConfirmDialog
      trigger={
        <Button variant="destructive" className="w-full sm:w-auto">
          <Trash2 className="h-4 w-4" />
          Delete account
        </Button>
      }
      open={open}
      onOpenChange={setOpen}
      title="Delete your account?"
      description={`Your account, files and links will be deleted permanently.${canExport ? ' Export what you need first.' : ''}`}
      confirmLabel="Delete account permanently"
      cancelLabel="Keep account"
      destructive
      busy={busy}
      error={error}
      onConfirm={() => void removeAccount()}
    />
  )
}
