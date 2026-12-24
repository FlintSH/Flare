import type { ComponentProps } from 'react'

import { Loader2 } from 'lucide-react'

import { keepForInlineEditor } from '@/components/file/sheet/row-helpers'
import { Button } from '@/components/ui/button'
import {
  Sheet,
  SheetContent,
  SheetDescription,
  SheetTitle,
} from '@/components/ui/sheet'

import { RefusedRequest, retryable } from '@/lib/client/request'
import { cn } from '@/lib/utils'

/** The sheet beside the page: one file's, several files' or a link's. */
export function SheetFrame({
  open,
  onClose,
  ...content
}: {
  open: boolean
  onClose: () => void
} & ComponentProps<typeof SheetContent>) {
  return (
    <Sheet open={open} onOpenChange={(open) => !open && onClose()}>
      <SheetContent
        inert={!open}
        side="right"
        // A light scrim, no blur: the page you came from stays in view.
        overlayClassName="bg-[color-mix(in_srgb,var(--scrim)_60%,transparent)] backdrop-blur-none"
        // Esc in a field being edited closes that field, not the sheet.
        onEscapeKeyDown={(event) => {
          if (keepForInlineEditor(event)) event.preventDefault()
        }}
        // The sheet itself takes focus, not its close button.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          ;(event.currentTarget as HTMLElement | null)?.focus()
        }}
        tabIndex={-1}
        className="flex w-full flex-col gap-0 overflow-hidden p-0 outline-none sm:max-w-[30rem]"
        {...content}
      />
    </Sheet>
  )
}

export type SheetStatus = 'loading' | 'ready' | 'missing' | 'failed'

/** Refused for what was asked, such as a malformed id: there is nothing to open. */
export const refusedFor = (failure: unknown) =>
  failure instanceof RefusedRequest &&
  failure.status >= 400 &&
  !retryable(failure)

/** Opening, missing, or failed: what a sheet shows without its file or link. */
export function SheetPlaceholder({
  status,
  missing,
  failed,
  onRetry,
}: {
  status: SheetStatus
  missing: { title: string; description: string }
  /** The title when the request failed. */
  failed: string
  onRetry: () => void
}) {
  const { title, description } =
    status === 'missing'
      ? missing
      : status === 'failed'
        ? { title: failed, description: 'Check your connection and try again.' }
        : { title: 'Opening…', description: ' ' }
  return (
    <div
      className={cn(
        'flex flex-1 flex-col items-center justify-center gap-2 p-8 text-center',
        status === 'loading' && 'animate-reveal'
      )}
    >
      <SheetTitle className="text-base">{title}</SheetTitle>
      <SheetDescription>{description}</SheetDescription>
      {status === 'failed' && (
        <Button variant="outline" size="sm" onClick={onRetry}>
          Try again
        </Button>
      )}
      {status === 'loading' && (
        <Loader2 className="h-5 w-5 animate-spin text-muted-foreground" />
      )}
    </div>
  )
}
