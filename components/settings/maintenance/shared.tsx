import type { ReactNode } from 'react'

import { ChevronDown } from 'lucide-react'

import { Button, type ButtonProps } from '@/components/ui/button'
import {
  Collapsible,
  CollapsibleContent,
  CollapsibleTrigger,
} from '@/components/ui/collapsible'

import type { MaintenanceActionInput } from '@/lib/maintenance/schema'
import type { CheckSeverity } from '@/lib/maintenance/types'
import Link from '@/lib/router/link'
import { cn } from '@/lib/utils'

export type Controls = {
  disabled: boolean
  storageDisabled: boolean
  run: (input: MaintenanceActionInput) => void
}

export function ActionButton({ className, ...props }: ButtonProps) {
  return (
    <Button
      type="button"
      variant="outline"
      size="sm"
      className={cn('min-h-11 sm:min-h-8', className)}
      {...props}
    />
  )
}

// The same operation must be available under the same conditions in
// Needs attention and in the area that owns it.
const tasks = {
  'probe-storage': {
    label: 'Test storage',
    disabledBy: 'storageDisabled',
    input: { action: 'probe_storage' },
  },
  'retry-video-frames': {
    label: 'Retry failed videos',
    disabledBy: 'disabled',
    input: { action: 'clear_video_frames', mode: 'failed_only' },
  },
  'recalculate-quotas': {
    label: 'Recalculate quotas',
    disabledBy: 'storageDisabled',
    input: { action: 'recalculate_quotas' },
  },
} as const

export function TaskButton({
  controls,
  task,
}: {
  controls: Controls
  task: keyof typeof tasks
}) {
  const { label, disabledBy, input } = tasks[task]
  return (
    <ActionButton
      disabled={controls[disabledBy]}
      onClick={() => controls.run(input)}
    >
      {label}
    </ActionButton>
  )
}

const tones = {
  ok: 'bg-success',
  warning: 'bg-warning',
  error: 'bg-danger',
  info: 'bg-muted-foreground',
}

export function Dot({ status }: { status: CheckSeverity }) {
  return (
    <span
      aria-hidden
      className={cn('inline-block size-2 shrink-0 rounded-full', tones[status])}
    />
  )
}

export function Disclosure({
  label,
  children,
  className,
}: {
  label: ReactNode
  children: ReactNode
  className?: string
}) {
  return (
    <Collapsible>
      <CollapsibleTrigger
        className={cn(
          'group flex min-h-11 w-full items-center justify-between gap-2 rounded-md text-left text-sm font-medium hover:text-primary',
          className
        )}
      >
        {label}
        <ChevronDown className="size-4 shrink-0 text-muted-foreground group-data-[state=open]:rotate-180" />
      </CollapsibleTrigger>
      <CollapsibleContent className="pb-3">{children}</CollapsibleContent>
    </Collapsible>
  )
}

export function SearchLink() {
  const href = '?section=general#image-search'
  return (
    <ActionButton asChild>
      <Link
        href={href}
        onClick={(event) => {
          if (
            event.button !== 0 ||
            event.metaKey ||
            event.ctrlKey ||
            event.shiftKey ||
            event.altKey
          ) {
            return
          }
          // Keep the form and unsaved edits mounted while usePreferenceSection reveals Search.
          event.preventDefault()
          window.history.pushState(null, '', href)
          window.dispatchEvent(new HashChangeEvent('hashchange'))
        }}
      >
        Open search
      </Link>
    </ActionButton>
  )
}

export function CheckRow({
  checked,
  onChange,
  disabled,
  children,
}: {
  checked: boolean
  onChange: (checked: boolean) => void
  disabled: boolean
  children: ReactNode
}) {
  return (
    <label className="flex min-h-11 items-center gap-3 py-2 text-sm has-[:enabled]:cursor-pointer">
      <input
        type="checkbox"
        className="size-4 shrink-0 accent-primary"
        checked={checked}
        disabled={disabled}
        onChange={(event) => onChange(event.target.checked)}
      />
      {children}
    </label>
  )
}
