'use client'

import { type ReactNode, useId, useState } from 'react'

import { Globe, Loader2, Lock, type LucideIcon } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

import { filePasswordHint } from '@/lib/files/password-rules'
import { cn } from '@/lib/utils'

import { useReturnFocus } from '@/hooks/use-return-focus'

/**
 * The file sheet's rows and their controls: one implementation for a file's
 * own sheet, the sheet for several files, and the dialog a moderator changes
 * another account's file in.
 */

/** The sheet beside the page: full width on a phone, its rows edge to edge. */
export const sheetClassName =
  'flex w-full flex-col gap-0 overflow-hidden p-0 outline-none sm:max-w-[30rem]'

/** A light scrim, no blur: the page you came from stays in view. */
export const sheetOverlayClassName =
  'bg-[color-mix(in_srgb,var(--scrim)_60%,transparent)] backdrop-blur-none'

/** One property: its name in a narrow column, its value and controls beside it. */
export function Row({
  label,
  busy,
  children,
  below,
  className,
}: {
  label: string
  busy?: boolean
  children: ReactNode
  /** What opens under the row, across its width. */
  below?: ReactNode
  /** For another width or padding, where the row sits in a dialog. */
  className?: string
}) {
  return (
    <div
      className={cn(
        'grid grid-cols-[5.5rem_minmax(0,1fr)] items-start gap-3 px-5 py-2.5',
        className
      )}
    >
      <dt className="flex min-h-8 items-center gap-1.5 text-sm font-medium text-muted-foreground [@media(pointer:coarse)]:min-h-11">
        {label}
        {busy && (
          <Loader2 className="h-3 w-3 animate-spin" aria-label="Saving" />
        )}
      </dt>
      <dd className="min-w-0">{children}</dd>
      {below && <dd className="col-span-2 min-w-0">{below}</dd>}
    </div>
  )
}

/** A row's value as plain words, on the line its controls would sit on. */
export const rowTextClassName =
  'flex min-h-8 items-center text-sm [@media(pointer:coarse)]:min-h-11'

/** Two or more choices side by side, one of them on. */
export function Segments<Value extends string>({
  label,
  value,
  options,
  onChange,
  disabled,
  describedBy,
}: {
  label: string
  /** Null when none is on: unknown, or different for each file. */
  value: Value | null
  options: readonly {
    value: Value
    label: string
    icon?: LucideIcon
    disabled?: boolean
  }[]
  onChange: (value: Value) => void
  disabled?: boolean
  /** The id of the words that explain why none is on. */
  describedBy?: string
}) {
  const usable = options.filter((option) => !disabled && !option.disabled)
  // One stop on Tab, as a radio group: the chosen option (or the first).
  const stop = usable.some((option) => option.value === value)
    ? value
    : usable[0]?.value
  return (
    <div
      role="radiogroup"
      aria-label={label}
      aria-describedby={describedBy}
      // The arrows move between options; Space or Enter chooses one. Moving
      // alone changes nothing: here a choice can make a file public.
      onKeyDown={(event) => {
        const step =
          event.key === 'ArrowRight' || event.key === 'ArrowDown'
            ? 1
            : event.key === 'ArrowLeft' || event.key === 'ArrowUp'
              ? -1
              : 0
        if (!step || usable.length < 2) return
        event.preventDefault()
        const buttons = [...event.currentTarget.querySelectorAll('button')]
        // From the option that has focus (else the chosen one).
        const focused =
          options[buttons.indexOf(event.target as HTMLButtonElement)]
        const at =
          usable.indexOf(focused) >= 0
            ? usable.indexOf(focused)
            : usable.findIndex((option) => option.value === value)
        const next =
          usable[(Math.max(at, 0) + step + usable.length) % usable.length]
        buttons[options.indexOf(next)]?.focus()
      }}
      className="flex flex-wrap gap-1 rounded-xl border border-border/40 bg-muted/60 p-1 dark:bg-muted/25"
    >
      {options.map((option) => {
        const on = option.value === value
        const Icon = option.icon
        return (
          <button
            key={option.value}
            type="button"
            role="radio"
            aria-checked={on}
            tabIndex={option.value === stop ? 0 : -1}
            disabled={disabled || option.disabled}
            onClick={() => !on && onChange(option.value)}
            className={cn(
              // The options share the width, so the padding only sets how
              // narrow they can get: a little less where a dialog is tight.
              'inline-flex h-8 flex-1 items-center justify-center gap-1.5 whitespace-nowrap rounded-lg border border-transparent px-2 text-sm text-muted-foreground transition-colors hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 sm:px-2.5',
              on &&
                'border-border bg-background font-medium text-foreground shadow-sm dark:border-border/60'
            )}
          >
            {Icon && (
              <Icon
                className={cn('h-3.5 w-3.5', on && 'text-primary')}
                aria-hidden="true"
              />
            )}
            {option.label}
          </button>
        )
      })}
    </div>
  )
}

export type Access = 'PUBLIC' | 'PRIVATE'

const ACCESS_OPTIONS = [
  { value: 'PUBLIC', label: 'Public', icon: Globe },
  { value: 'PRIVATE', label: 'Private', icon: Lock },
] as const

/** Public or Private, side by side: who can open a file. */
export function AccessSegments({
  value,
  disabled,
  describedBy,
  onChange,
}: {
  /** Null when unknown, or when the files differ. */
  value: Access | null
  disabled?: boolean
  describedBy?: string
  onChange: (value: Access) => void
}) {
  return (
    <Segments
      label="Who can open it"
      value={value}
      options={ACCESS_OPTIONS}
      disabled={disabled}
      describedBy={describedBy}
      onChange={onChange}
    />
  )
}

/**
 * The Password row. A private file with no password keeps the row, which
 * says why there is nothing to set.
 */
export function PasswordRow({
  visibility,
  hasPassword,
  saving,
  locked,
  onSet,
  onRemove,
  className,
}: {
  /** Null when unknown: a moderator's list doesn't say it for a file with a password. */
  visibility: Access | null
  hasPassword: boolean
  /** A password change is saving. */
  saving: boolean
  /** Any change is saving: the controls wait. */
  locked: boolean
  /** Answers true once the password is saved. */
  onSet: (password: string) => Promise<boolean>
  onRemove: () => void
  className?: string
}) {
  return (
    <Row label="Password" busy={saving} className={className}>
      {visibility === 'PRIVATE' && !hasPassword ? (
        <p className={cn(rowTextClassName, 'text-muted-foreground')}>
          Private files don’t need a password.
        </p>
      ) : (
        <PasswordControls
          hasPassword={hasPassword}
          busy={locked}
          onSet={onSet}
          onRemove={onRemove}
        />
      )}
    </Row>
  )
}

function PasswordControls({
  hasPassword,
  busy,
  onSet,
  onRemove,
}: {
  hasPassword: boolean
  busy: boolean
  onSet: (password: string) => Promise<boolean>
  onRemove: () => void
}) {
  // Null while the field is closed.
  const [password, setPassword] = useState<string | null>(null)
  const [opener, returnFocus] = useReturnFocus(!busy)
  const hintId = useId()
  const hint = password ? filePasswordHint(password) : null
  // Closing the field puts focus back on the button that opened it.
  const close = () => {
    setPassword(null)
    returnFocus()
  }
  if (password === null)
    return (
      <div className={cn(rowTextClassName, 'gap-1')}>
        <span className="flex-1 text-muted-foreground">
          {hasPassword ? 'Required' : 'None'}
        </span>
        <Button
          ref={opener}
          type="button"
          variant="ghost"
          size="sm"
          className="h-8"
          disabled={busy}
          onClick={() => setPassword('')}
        >
          {hasPassword ? 'Change' : 'Add'}
        </Button>
        {hasPassword && (
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8 text-muted-foreground"
            disabled={busy}
            onClick={onRemove}
          >
            Remove
          </Button>
        )}
      </div>
    )
  return (
    // react-doctor-disable-next-line react-doctor/no-prevent-default -- an inline editor in a client-only sheet or dialog: it saves through the API and keeps the field on a failed save
    <form
      data-inline-editor
      // Esc anywhere in the field (its buttons too) closes it.
      onKeyDown={(event) => {
        if (event.key !== 'Escape') return
        event.stopPropagation()
        // Not while it saves: a failed save keeps the field.
        if (!busy) close()
      }}
      className="space-y-1"
      onSubmit={async (event) => {
        event.preventDefault()
        if (!password || hint) return
        // A failed save keeps the field and what's in it.
        if (await onSet(password)) close()
      }}
    >
      {/* Save and Cancel drop under the field when there's no room beside it. */}
      <div className="flex flex-wrap items-center gap-2">
        <Input
          type="password"
          autoFocus
          autoComplete="new-password"
          aria-label="New password"
          readOnly={busy}
          placeholder="New password"
          value={password}
          aria-invalid={Boolean(hint)}
          aria-describedby={hint ? hintId : undefined}
          onChange={(event) => setPassword(event.target.value)}
          className="h-8 min-w-0 flex-1 basis-40"
        />
        {/* Together, so one never drops without the other. */}
        <div className="flex items-center gap-2">
          <Button
            type="submit"
            size="sm"
            className="h-8"
            disabled={!password || Boolean(hint) || busy}
          >
            Save
          </Button>
          <Button
            type="button"
            variant="ghost"
            size="sm"
            className="h-8"
            disabled={busy}
            onClick={close}
          >
            Cancel
          </Button>
        </div>
      </div>
      {hint && (
        <p id={hintId} role="alert" className="text-xs text-destructive">
          {hint}
        </p>
      )}
    </form>
  )
}
