import type { ReactNode } from 'react'

import { ConfirmDialog } from '@/components/shared/confirm-dialog'
import { Button } from '@/components/ui/button'

import type { DialogState } from './secret-dialog'

/** Confirmation steps go back to the form. Other forms close on Cancel. */
export function SubmitActions({
  dialog,
  onBack,
  disabled = false,
  children,
}: {
  dialog: DialogState
  onBack?: () => void
  disabled?: boolean
  children: ReactNode
}) {
  return (
    <>
      <Button
        type="button"
        variant="outline"
        disabled={dialog.busy}
        onClick={onBack ?? dialog.close}
      >
        {onBack ? 'Back' : 'Cancel'}
      </Button>
      <Button type="submit" disabled={dialog.busy || disabled}>
        {children}
      </Button>
    </>
  )
}

type EditActionsProps = {
  dialog: DialogState
  canSave: boolean
  name: string
  removalDescription: string
} & (
  | { onDisconnect: () => void }
  | {
      onDelete: () => void
      /** A tool this version does not know has no file to make again. */
      renewLabel: string | null
      onRenew: () => void
    }
)

/** Agents can disconnect. Tokens and webhooks can be deleted or renewed. */
export function EditActions(props: EditActionsProps) {
  const { dialog, canSave, name, removalDescription } = props
  const deletable = 'onDelete' in props
  const label = deletable ? 'Delete' : 'Disconnect'
  const confirm = (
    <ConfirmDialog
      trigger={
        <Button
          type="button"
          variant="ghost"
          className="text-destructive hover:bg-danger/10 hover:text-destructive"
          disabled={dialog.busy}
        >
          {label}
        </Button>
      }
      confirmLabel={label}
      destructive
      title={`${label} ${name}?`}
      description={removalDescription}
      onConfirm={deletable ? props.onDelete : props.onDisconnect}
    />
  )

  return (
    <>
      {deletable ? (
        <div className="grid grid-cols-2 gap-2 sm:flex">
          {confirm}
          {props.renewLabel && (
            <Button
              type="button"
              variant="outline"
              disabled={dialog.busy}
              onClick={props.onRenew}
            >
              {props.renewLabel}
            </Button>
          )}
        </div>
      ) : (
        confirm
      )}
      <div className="grid grid-cols-2 gap-2 sm:flex">
        <SubmitActions dialog={dialog} disabled={!canSave}>
          {dialog.busy ? 'Saving…' : 'Save'}
        </SubmitActions>
      </div>
    </>
  )
}
