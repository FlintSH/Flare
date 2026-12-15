'use client'

import * as RadioGroupPrimitive from '@radix-ui/react-radio-group'

/**
 * One choice among a few, drawn as a row of chips. It is a radio group: the
 * arrow keys move between the chips and Tab leaves the row.
 */
export function ChipRadio<Value extends string>({
  compact,
  labelledBy,
  label,
  value,
  onValueChange,
  options,
  disabled,
}: {
  /** The id of the visible text that names the row. */
  labelledBy?: string
  compact?: boolean
  /** The row's name, when nothing visible names it. */
  label?: string
  value: Value
  onValueChange: (value: Value) => void
  options: readonly { value: Value; label: string }[]
  disabled?: boolean
}) {
  return (
    <>
      {compact && (
        <select
          aria-label={label}
          aria-labelledby={labelledBy}
          value={value}
          disabled={disabled}
          onChange={(event) => onValueChange(event.target.value as Value)}
          className="h-10 w-full min-w-0 rounded-lg border bg-background px-2 text-sm font-medium focus-visible:ring-2 focus-visible:ring-ring sm:hidden"
        >
          {options.map((option) => (
            <option key={option.value} value={option.value}>
              {option.label}
            </option>
          ))}
        </select>
      )}
      <RadioGroupPrimitive.Root
        aria-labelledby={labelledBy}
        aria-label={label}
        value={value}
        onValueChange={(next) => onValueChange(next as Value)}
        disabled={disabled}
        className={
          compact
            ? 'hidden flex-wrap gap-1.5 sm:flex'
            : 'flex flex-wrap gap-1.5'
        }
      >
        {options.map((option) => (
          <RadioGroupPrimitive.Item
            key={option.value}
            value={option.value}
            data-flare-control=""
            className="inline-flex h-9 items-center whitespace-nowrap rounded-lg border bg-muted/30 px-3 text-sm font-medium text-muted-foreground transition-colors hover:border-primary/50 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background disabled:pointer-events-none disabled:opacity-50 data-[state=checked]:border-primary data-[state=checked]:bg-primary/5 data-[state=checked]:text-foreground sm:h-8"
          >
            {option.label}
          </RadioGroupPrimitive.Item>
        ))}
      </RadioGroupPrimitive.Root>
    </>
  )
}
