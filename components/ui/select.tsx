import * as React from 'react'

import * as SelectPrimitive from '@radix-ui/react-select'
import { Check, ChevronDown, ChevronUp } from 'lucide-react'

import { cn } from '@/lib/utils'

import { Label } from './label'

type SelectProps<T extends string> = Pick<
  React.ComponentProps<typeof SelectPrimitive.Trigger>,
  'className' | 'aria-label' | 'aria-describedby' | 'id' | 'disabled'
> & {
  value: T
  onValueChange: (value: T) => void
  placeholder?: string
  children: React.ReactNode
}

const scrollButton = 'flex cursor-default items-center justify-center py-1'

/** One controlled menu. Its id, accessible name and size belong to the trigger. */
export function Select<T extends string>({
  value,
  onValueChange,
  disabled,
  placeholder,
  className,
  children,
  ...trigger
}: SelectProps<T>) {
  return (
    <SelectPrimitive.Root
      value={value}
      onValueChange={onValueChange}
      disabled={disabled}
    >
      <SelectPrimitive.Trigger
        data-flare-control=""
        className={cn(
          'flex h-9 w-full items-center justify-between gap-1.5 whitespace-nowrap rounded-md border border-control bg-transparent px-3 py-2 text-base shadow-sm md:text-sm placeholder:text-muted-foreground disabled:cursor-not-allowed disabled:opacity-50 [&>span]:truncate',
          className
        )}
        {...trigger}
      >
        <SelectPrimitive.Value placeholder={placeholder} />
        <SelectPrimitive.Icon asChild>
          <ChevronDown className="h-4 w-4 shrink-0 opacity-50" />
        </SelectPrimitive.Icon>
      </SelectPrimitive.Trigger>
      <SelectPrimitive.Portal>
        <SelectPrimitive.Content
          collisionPadding={16}
          position="popper"
          className={cn(
            'relative z-50 max-h-96 min-w-[8rem] overflow-hidden rounded-xl border border-border bg-overlay text-popover-foreground shadow-lg shadow-black/20 dark:shadow-black/60 data-[state=open]:animate-in data-[state=closed]:animate-out data-[state=closed]:fade-out-0 data-[state=open]:fade-in-0 data-[state=closed]:zoom-out-95 data-[state=open]:zoom-in-95 data-[side=bottom]:slide-in-from-top-2 data-[side=left]:slide-in-from-right-2 data-[side=right]:slide-in-from-left-2 data-[side=top]:slide-in-from-bottom-2',
            'max-w-[var(--radix-select-content-available-width)] data-[side=bottom]:translate-y-1 data-[side=left]:-translate-x-1 data-[side=right]:translate-x-1 data-[side=top]:-translate-y-1'
          )}
        >
          <SelectPrimitive.ScrollUpButton className={scrollButton}>
            <ChevronUp className="h-4 w-4" />
          </SelectPrimitive.ScrollUpButton>
          <SelectPrimitive.Viewport className="p-1 h-[var(--radix-select-trigger-height)] w-full min-w-[var(--radix-select-trigger-width)]">
            {children}
          </SelectPrimitive.Viewport>
          <SelectPrimitive.ScrollDownButton className={scrollButton}>
            <ChevronDown className="h-4 w-4" />
          </SelectPrimitive.ScrollDownButton>
        </SelectPrimitive.Content>
      </SelectPrimitive.Portal>
    </SelectPrimitive.Root>
  )
}

/** A visible label and its menu, arranged as a single form field. */
export function SelectField<T extends string>({
  label,
  fieldClassName = 'space-y-2',
  ...control
}: SelectProps<T> & { id: string; label: string; fieldClassName?: string }) {
  return (
    <div className={fieldClassName}>
      <Label htmlFor={control.id}>{label}</Label>
      <Select {...control} />
    </div>
  )
}

export function SelectItem({
  className,
  children,
  ...props
}: React.ComponentProps<typeof SelectPrimitive.Item>) {
  return (
    <SelectPrimitive.Item
      className={cn(
        'relative flex w-full cursor-default select-none items-center rounded-sm py-1.5 pl-2 pr-8 text-sm outline-none [overflow-wrap:anywhere] focus:bg-accent focus:text-accent-foreground data-[disabled]:pointer-events-none data-[disabled]:opacity-50',
        className
      )}
      {...props}
    >
      <span className="absolute right-2 flex h-3.5 w-3.5 items-center justify-center">
        <SelectPrimitive.ItemIndicator>
          <Check className="h-4 w-4" />
        </SelectPrimitive.ItemIndicator>
      </span>
      <SelectPrimitive.ItemText>{children}</SelectPrimitive.ItemText>
    </SelectPrimitive.Item>
  )
}
