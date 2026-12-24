import type { FormEvent, ReactNode } from 'react'

import {
  formDialogBodyClassName,
  formDialogFooterClassName,
} from '@/components/shared/form-styles'
import {
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'

import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { FormError } from './connection-fields'

/** One step of a `SecretDialog`: its fields scroll between title and footer. */
export function DialogStep({
  title,
  description,
  onSubmit,
  error = '',
  footer,
  footerClassName,
  children,
}: {
  title: string
  description?: ReactNode
  /** Makes the step a form. */
  onSubmit?: (event: FormEvent<HTMLFormElement>) => void
  error?: string
  footer: ReactNode
  footerClassName?: string
  children?: ReactNode
}) {
  const parts = (
    <>
      <div ref={scrollFadeRef} className={formDialogBodyClassName}>
        {children}
        <FormError error={error} />
      </div>
      <DialogFooter className={cn(formDialogFooterClassName, footerClassName)}>
        {footer}
      </DialogFooter>
    </>
  )
  const className = 'flex min-h-0 flex-1 flex-col'
  return (
    <>
      <DialogHeader className="shrink-0">
        <DialogTitle>{title}</DialogTitle>
        {description && (
          <DialogDescription className="break-words">
            {description}
          </DialogDescription>
        )}
      </DialogHeader>
      {onSubmit ? (
        <form onSubmit={onSubmit} noValidate className={className}>
          {parts}
        </form>
      ) : (
        <div className={className}>{parts}</div>
      )}
    </>
  )
}
