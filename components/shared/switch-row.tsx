import { type ComponentProps, type ReactNode, useId } from 'react'

import { Circle } from 'lucide-react'

import { Label } from '@/components/ui/label'
import { Switch } from '@/components/ui/switch'

import { cn } from '@/lib/utils'

/** Marks a control whose value isn't saved yet. */
export const changedFieldClassName =
  'border-primary bg-primary/5 [&:not(:focus-visible)]:ring-1 [&:not(:focus-visible)]:ring-primary'

export function ChangeIndicator() {
  return (
    <div className="flex items-center">
      <Circle className="h-2 w-2 fill-primary text-primary animate-pulse" />
    </div>
  )
}

/** The switch row used across Settings. `children` go below the hint. */
export function SwitchRow({
  id,
  label,
  hint,
  changed = false,
  children,
  ...control
}: {
  id?: string
  label: string
  hint?: ReactNode
  changed?: boolean
  children?: ReactNode
} & Pick<
  ComponentProps<typeof Switch>,
  'checked' | 'disabled' | 'onCheckedChange'
>) {
  const ownId = useId()
  const switchId = id ?? ownId
  const hintId = `${switchId}-description`
  return (
    <div className="flex items-center justify-between gap-4">
      <div className="min-w-0 flex-1 space-y-0.5">
        <Label htmlFor={switchId}>{label}</Label>
        {hint && (
          <p
            id={hintId}
            className="max-w-prose text-pretty text-sm leading-relaxed text-muted-foreground"
          >
            {hint}
          </p>
        )}
        {children}
      </div>
      <div className="flex shrink-0 items-center gap-2">
        {changed && <ChangeIndicator />}
        <Switch
          {...control}
          id={switchId}
          aria-describedby={hint ? hintId : undefined}
          className={cn(changed && changedFieldClassName)}
        />
      </div>
    </div>
  )
}
