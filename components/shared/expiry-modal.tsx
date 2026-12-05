'use client'

import { useState } from 'react'

import { ExpiryAction } from '@/types/events'
import { format } from 'date-fns'
import { CalendarIcon, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Calendar } from '@/components/ui/calendar'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'
import {
  Popover,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import { cn } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'

type Preset = 'hour' | 'day' | 'week' | 'month'

const PRESETS: { value: Preset; label: string }[] = [
  { value: 'hour', label: '1 hour' },
  { value: 'day', label: '1 day' },
  { value: 'week', label: '1 week' },
  { value: 'month', label: '1 month' },
]

// One selected look for the dialog's choices, matching other selected cards.
const selectedOption = 'border-primary bg-primary/5'

interface ExpiryModalProps {
  isOpen: boolean
  onOpenChange: (open: boolean) => void
  onConfirm: (expiresAt: Date | null, action?: ExpiryAction) => Promise<void>
  initialDate?: Date | null
  initialAction?: ExpiryAction
  title?: string
  description?: string
}

export function ExpiryModal({
  isOpen,
  onOpenChange,
  onConfirm,
  initialDate,
  initialAction = ExpiryAction.DELETE,
  title = 'Configure expiration',
  description = 'Set when this file should expire.',
}: ExpiryModalProps) {
  // The form starts over when the dialog opens or, while open, when its
  // starting value changes, not each time a caller makes a new Date for the
  // same moment. A dialog closing keeps what it showed.
  const initialTime = initialDate?.getTime() ?? null
  const start = `${initialTime}:${initialAction}`
  const [form, setForm] = useState({ open: isOpen, start, round: 0 })
  if (isOpen !== form.open || (isOpen && start !== form.start)) {
    setForm({
      open: isOpen,
      start: isOpen ? start : form.start,
      round: isOpen && !form.open ? form.round + 1 : form.round,
    })
  }
  return (
    <Dialog open={isOpen} onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md">
        <ExpiryForm
          key={`${form.round}:${form.start}`}
          initialTime={initialTime}
          initialAction={initialAction}
          onOpenChange={onOpenChange}
          onConfirm={onConfirm}
          title={title}
          description={description}
        />
      </DialogContent>
    </Dialog>
  )
}

/** The date a quick option gives, counted from `date` (which it changes). */
function presetDate(date: Date, value: Preset) {
  switch (value) {
    case 'hour':
      date.setHours(date.getHours() + 1)
      break
    case 'day':
      date.setDate(date.getDate() + 1)
      date.setHours(23, 59, 59, 999)
      break
    case 'week':
      date.setDate(date.getDate() + 7)
      date.setHours(23, 59, 59, 999)
      break
    case 'month':
      date.setMonth(date.getMonth() + 1)
      date.setHours(23, 59, 59, 999)
      break
  }
  return date
}

function ExpiryForm({
  initialTime,
  initialAction,
  onOpenChange,
  onConfirm,
  title,
  description,
}: {
  initialTime: number | null
  initialAction: ExpiryAction
  onOpenChange: (open: boolean) => void
  onConfirm: (expiresAt: Date | null, action?: ExpiryAction) => Promise<void>
  title: string
  description: string
}) {
  const { user } = usePermissions()
  const permitted = (expiry: ExpiryAction) =>
    allows(user, EXPIRY_EFFECTS[expiry])
  const [expiresAt, setDate] = useState<Date | null>(() =>
    initialTime === null ? null : new Date(initialTime)
  )
  // When the date last changed or the dialog opened. Rendering compares the
  // date with this instead of reading the clock.
  const [checkedAt, setCheckedAt] = useState(() => Date.now())
  // The quick option that produced the current date, if any. Any other edit
  // clears it, so a highlighted option always matches the date shown.
  const [preset, setPreset] = useState<Preset | null>(null)
  const [action, setAction] = useState<ExpiryAction>(initialAction)
  const [isLoading, setIsLoading] = useState(false)
  const setExpiresAt = (date: Date | null) => {
    setPreset(null)
    setDate(date)
    setCheckedAt(Date.now())
  }

  const handleConfirm = async () => {
    setIsLoading(true)
    try {
      await onConfirm(expiresAt, action)
      onOpenChange(false)
    } catch {}
    setIsLoading(false)
  }

  const handleCancel = () => {
    setExpiresAt(initialTime === null ? null : new Date(initialTime))
    setAction(initialAction)
    onOpenChange(false)
  }

  const setPresetExpiry = (value: Preset) => {
    const date = new Date()
    setCheckedAt(date.getTime())
    setDate(presetDate(date, value))
    setPreset(value)
  }

  return (
    <>
      <DialogHeader>
        <DialogTitle>{title}</DialogTitle>
        {description && <DialogDescription>{description}</DialogDescription>}
      </DialogHeader>

      <div className="space-y-4">
        <ExpiryActionChoice
          action={action}
          onActionChange={setAction}
          canDelete={permitted(ExpiryAction.DELETE)}
          canMakePrivate={permitted(ExpiryAction.SET_PRIVATE)}
        />
        <div
          role="group"
          aria-labelledby="expiry-quick-label"
          className="space-y-2"
        >
          <p id="expiry-quick-label" className="text-sm font-medium">
            Quick options
          </p>
          <div className="grid grid-cols-2 gap-2">
            {PRESETS.map((option) => (
              <Button
                key={option.value}
                type="button"
                variant="outline"
                aria-pressed={preset === option.value}
                onClick={() => setPresetExpiry(option.value)}
                className={cn(preset === option.value && selectedOption)}
              >
                {option.label}
              </Button>
            ))}
          </div>
        </div>

        <CustomDate
          expiresAt={expiresAt}
          fromPreset={preset !== null}
          checkedAt={checkedAt}
          onChange={setExpiresAt}
        />

        {expiresAt && (
          <Button
            type="button"
            variant="outline"
            onClick={() => setExpiresAt(null)}
            className="w-full"
          >
            Remove expiration
          </Button>
        )}

        {expiresAt && <ExpirySummary expiresAt={expiresAt} action={action} />}
      </div>

      <DialogFooter className="mt-6">
        <Button variant="outline" onClick={handleCancel} disabled={isLoading}>
          Cancel
        </Button>
        <Button
          onClick={handleConfirm}
          disabled={isLoading || (Boolean(expiresAt) && !permitted(action))}
        >
          {isLoading ? (
            <>
              <Loader2 className="h-4 w-4 animate-spin" />
              {expiresAt ? 'Setting…' : 'Removing…'}
            </>
          ) : (
            <>{expiresAt ? 'Set expiration' : 'Remove expiration'}</>
          )}
        </Button>
      </DialogFooter>
    </>
  )
}

function ExpiryActionChoice({
  action,
  onActionChange,
  canDelete,
  canMakePrivate,
}: {
  action: ExpiryAction
  onActionChange: (action: ExpiryAction) => void
  canDelete: boolean
  canMakePrivate: boolean
}) {
  return (
    <>
      <div
        role="group"
        aria-labelledby="expiry-action-label"
        className="space-y-2"
      >
        <p id="expiry-action-label" className="text-sm font-medium">
          When file expires
        </p>
        <div className="grid grid-cols-2 gap-2">
          <Button
            type="button"
            variant="outline"
            aria-pressed={action === ExpiryAction.DELETE}
            disabled={!canDelete}
            onClick={() => onActionChange(ExpiryAction.DELETE)}
            className={cn(action === ExpiryAction.DELETE && selectedOption)}
          >
            Delete file
          </Button>
          <Button
            type="button"
            variant="outline"
            aria-pressed={action === ExpiryAction.SET_PRIVATE}
            disabled={!canMakePrivate}
            onClick={() => onActionChange(ExpiryAction.SET_PRIVATE)}
            className={cn(
              action === ExpiryAction.SET_PRIVATE && selectedOption
            )}
          >
            Set to private
          </Button>
        </div>
      </div>

      {(!canDelete || !canMakePrivate) && (
        <p className="text-xs text-muted-foreground">
          Scheduling deletion requires Delete files. Making a file private
          requires Share files. You can remove expiration if an inherited action
          is no longer allowed.
        </p>
      )}
    </>
  )
}

/** A day picked on the calendar: an hour from now today, else its end. */
function pickedDay(date: Date) {
  const now = new Date()
  const newDate = new Date(date)
  if (newDate.toDateString() === now.toDateString()) {
    newDate.setHours(now.getHours() + 1, now.getMinutes())
  } else {
    newDate.setHours(23, 59, 59, 999)
  }
  return newDate
}

function beforeToday(date: Date) {
  const today = new Date()
  today.setHours(0, 0, 0, 0)
  const targetDate = new Date(date)
  targetDate.setHours(0, 0, 0, 0)
  return targetDate < today
}

function CustomDate({
  expiresAt,
  fromPreset,
  checkedAt,
  onChange,
}: {
  expiresAt: Date | null
  fromPreset: boolean
  checkedAt: number
  onChange: (date: Date | null) => void
}) {
  return (
    <div className="space-y-2">
      <Label id="expiry-date-label" htmlFor="expiry-date">
        Custom date and time
      </Label>
      <Popover modal={true}>
        <PopoverTrigger asChild>
          <Button
            id="expiry-date"
            type="button"
            aria-labelledby="expiry-date-label expiry-date-value"
            variant="outline"
            className={cn(
              'w-full justify-start text-left font-normal',
              !expiresAt && 'text-muted-foreground',
              expiresAt && !fromPreset && selectedOption
            )}
          >
            <CalendarIcon className="h-4 w-4" aria-hidden="true" />
            <span id="expiry-date-value">
              {expiresAt ? format(expiresAt, 'PPP p') : 'Pick a date and time'}
            </span>
          </Button>
        </PopoverTrigger>
        <PopoverContent
          className="max-h-[min(70vh,var(--radix-popover-content-available-height))] w-auto max-w-[calc(100vw-2rem)] overflow-y-auto p-0"
          align="start"
          side="bottom"
          sideOffset={4}
          collisionPadding={16}
        >
          <div className="flex flex-col sm:flex-row">
            <div className="p-3">
              <Calendar
                mode="single"
                selected={expiresAt || undefined}
                onSelect={(date) => {
                  if (date) onChange(pickedDay(date))
                }}
                disabled={beforeToday}
                initialFocus
              />
            </div>

            {expiresAt && (
              <TimePanel
                expiresAt={expiresAt}
                checkedAt={checkedAt}
                onChange={onChange}
              />
            )}
          </div>
        </PopoverContent>
      </Popover>
    </div>
  )
}

const ADD_TIME = [
  { label: '+30min', minutes: 30 },
  { label: '+1hr', minutes: 60 },
  { label: '+2hr', minutes: 120 },
  { label: '+6hr', minutes: 360 },
]

/**
 * A time typed by hand, on the date already chosen. Earlier today becomes
 * five minutes from now; null means the time isn't one.
 */
function typedTime(expiresAt: Date, value: string) {
  const [hours, minutes] = value.split(':')
  const newDate = new Date(expiresAt)
  const newHour = parseInt(hours)
  const newMinute = parseInt(minutes)
  if (newHour < 0 || newHour > 23 || newMinute < 0 || newMinute > 59) {
    return null
  }
  newDate.setHours(newHour, newMinute)
  const now = new Date()
  if (newDate.toDateString() === now.toDateString() && newDate <= now) {
    const futureTime = new Date(now.getTime() + 5 * 60 * 1000)
    newDate.setHours(futureTime.getHours(), futureTime.getMinutes())
  }
  return newDate
}

function TimePanel({
  expiresAt,
  checkedAt,
  onChange,
}: {
  expiresAt: Date
  checkedAt: number
  onChange: (date: Date | null) => void
}) {
  const today = new Date(checkedAt).toDateString()
  const isToday = expiresAt.toDateString() === today
  return (
    <div className="space-y-4 border-t p-4 sm:min-w-[200px] sm:border-l sm:border-t-0">
      <div className="flex items-center justify-between">
        <Label className="text-sm font-medium">Time</Label>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          onClick={() => onChange(null)}
        >
          Clear
        </Button>
      </div>

      <div className="text-center">
        <div className="font-mono text-2xl font-medium">
          {String(expiresAt.getHours()).padStart(2, '0')}:
          {String(expiresAt.getMinutes()).padStart(2, '0')}
        </div>
        <div className="text-xs text-muted-foreground">
          {format(expiresAt, 'EEEE, MMMM d')}
        </div>
      </div>

      <div className="space-y-2">
        <Label className="text-xs text-muted-foreground">Add time</Label>
        <div className="grid grid-cols-2 gap-1">
          {ADD_TIME.map(({ label, minutes }) => (
            <Button
              key={label}
              type="button"
              variant="outline"
              size="sm"
              className="text-xs"
              onClick={() => {
                const newDate = new Date(expiresAt)
                newDate.setMinutes(newDate.getMinutes() + minutes)
                onChange(newDate)
              }}
            >
              {label}
            </Button>
          ))}
        </div>
      </div>

      <div className="space-y-2">
        <Label htmlFor="manual-time" className="text-xs text-muted-foreground">
          Or set manually
        </Label>
        <Input
          id="manual-time"
          type="time"
          value={expiresAt.toTimeString().slice(0, 5)}
          onChange={(e) => {
            const newDate = typedTime(expiresAt, e.target.value)
            if (newDate) onChange(newDate)
          }}
          className="text-center font-mono"
          min={
            isToday
              ? new Date(checkedAt + 5 * 60 * 1000).toTimeString().slice(0, 5)
              : undefined
          }
        />
      </div>

      {isToday && expiresAt.getTime() <= checkedAt && (
        <p
          role="alert"
          className="rounded-lg border border-danger/30 bg-danger/10 p-2 text-xs text-foreground"
        >
          Time must be at least 5 minutes from now.
        </p>
      )}
    </div>
  )
}

function ExpirySummary({
  expiresAt,
  action,
}: {
  expiresAt: Date
  action: ExpiryAction
}) {
  const deletes = action === ExpiryAction.DELETE
  return (
    <div className="rounded-xl border border-border bg-muted/30 p-3">
      <div className="flex items-center gap-2">
        <CalendarIcon className="h-4 w-4 shrink-0 text-muted-foreground" />
        <p className="text-sm font-medium">
          {deletes ? 'Auto-delete scheduled' : 'Auto-private scheduled'}
        </p>
      </div>
      <p className="mt-1 text-pretty text-sm text-muted-foreground">
        {deletes
          ? 'File will be permanently deleted on '
          : 'File will be set to private on '}
        {format(expiresAt, 'PPPP')}{' '}
        <span className="whitespace-nowrap">{format(expiresAt, 'p')}</span>
      </p>
    </div>
  )
}
