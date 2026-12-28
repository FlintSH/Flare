import { styled } from '@/components/ui/styled'

export const overlayClassName =
  'fixed inset-0 z-50 bg-scrim backdrop-blur-sm data-[state=open]:duration-200 data-[state=closed]:duration-150 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0'

// Auto margins keep the dialog's 1px lines on whole pixels. Content must
// stay a direct child of the portal so it can animate out.
export const contentClassName =
  'fixed inset-0 z-50 m-auto grid h-fit w-[calc(100%-2rem)] max-h-[90dvh] overflow-y-auto max-w-lg gap-4 rounded-2xl border border-border bg-overlay p-5 text-popover-foreground shadow-xl shadow-black/30 dark:shadow-black/70 sm:p-6 data-[state=open]:duration-200 data-[state=closed]:duration-150 data-[state=open]:ease-out data-[state=closed]:ease-in data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95'

// Dialogs, alert dialogs and sheets all use the same 28px title line.
export const titleClassName =
  'text-balance text-lg font-semibold tracking-tight'
export const descriptionClassName =
  'text-pretty text-sm leading-relaxed text-muted-foreground'

export const DialogFooter = styled(
  'div',
  'flex flex-col-reverse gap-2 sm:flex-row sm:justify-end'
)
