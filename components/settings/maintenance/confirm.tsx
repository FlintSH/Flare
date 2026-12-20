import { type ReactElement, type ReactNode, useId, useState } from 'react'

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
import { Input } from '@/components/ui/input'

import { cn } from '@/lib/utils'

export function Confirm({
  children,
  title,
  description,
  warning,
  requiredCount,
  label,
  disabled,
  onConfirm,
}: {
  children: ReactElement
  title: string
  description: ReactNode
  warning?: ReactNode
  requiredCount?: number
  label: string
  disabled: boolean
  onConfirm: (typed?: string) => void
}) {
  const id = useId()
  const [typed, setTyped] = useState('')
  return (
    <AlertDialog
      onOpenChange={(open) => {
        if (!open) setTyped('')
      }}
    >
      <AlertDialogTrigger asChild>{children}</AlertDialogTrigger>
      <AlertDialogContent className="tabular-nums">
        <AlertDialogHeader>
          <AlertDialogTitle>{title}</AlertDialogTitle>
          <AlertDialogDescription>{description}</AlertDialogDescription>
        </AlertDialogHeader>
        {warning}
        {requiredCount !== undefined && (
          <div className="space-y-2">
            <label htmlFor={id} className="text-sm font-medium">
              Type {requiredCount} to confirm
            </label>
            <Input
              id={id}
              className="min-h-11 sm:min-h-9"
              inputMode="numeric"
              autoComplete="off"
              value={typed}
              onChange={(event) => setTyped(event.target.value)}
            />
          </div>
        )}
        <AlertDialogFooter>
          <AlertDialogCancel className="min-h-11 sm:min-h-9">
            Cancel
          </AlertDialogCancel>
          <AlertDialogAction
            className={cn(destructiveActionClassName, 'min-h-11 sm:min-h-9')}
            disabled={
              disabled ||
              (requiredCount !== undefined && typed !== String(requiredCount))
            }
            onClick={() =>
              onConfirm(requiredCount === undefined ? undefined : typed)
            }
          >
            {label}
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
