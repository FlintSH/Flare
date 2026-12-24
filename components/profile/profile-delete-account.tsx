import { type ReactNode, useState } from 'react'

import { Trash2 } from 'lucide-react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Button } from '@/components/ui/button'

import { LOCAL_SIGN_IN_PATH } from '@/lib/auth/sign-in'
import { apiRequest, errorMessage } from '@/lib/client/request'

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
      setError(errorMessage(cause, 'Couldn’t delete your account. Try again.'))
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
