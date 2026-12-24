import { useState } from 'react'

import type { ExpiryAction } from '@/types/events'
import { format } from 'date-fns'
import { CalendarIcon, Loader2 } from 'lucide-react'

import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

/** A date as a datetime-local field writes it: local time, to the minute. */
const fieldValue = (date: Date) => format(date, "yyyy-MM-dd'T'HH:mm")

/** Asks for a date and time. Mount it to open it: it starts from its props. */
export function ExpiryModal({
  onOpenChange,
  onConfirm,
  initialDate,
  action,
}: {
  onOpenChange: (open: boolean) => void
  onConfirm: (expiresAt: Date) => Promise<void>
  initialDate: Date | null
  /** What happens then, for the summary. */
  action: `${ExpiryAction}`
}) {
  const [opened] = useState(() => new Date())
  const initialValue = initialDate ? fieldValue(initialDate) : ''
  const [value, setValue] = useState(initialValue)
  const [refused, setRefused] = useState(false)
  const [isLoading, setIsLoading] = useState(false)
  // The field drops seconds, so an unchanged date stays the one passed in.
  // Invalid while the field is empty or half typed: no comparison holds then.
  const expiresAt =
    initialDate && value === initialValue ? initialDate : new Date(value)

  const handleConfirm = async () => {
    if (!(expiresAt > new Date())) return setRefused(true)
    setIsLoading(true)
    try {
      await onConfirm(expiresAt)
      onOpenChange(false)
    } catch {}
    setIsLoading(false)
  }

  return (
    <Dialog open onOpenChange={onOpenChange}>
      <DialogContent className="sm:max-w-md" aria-describedby={undefined}>
        <DialogHeader>
          <DialogTitle>Choose when it expires</DialogTitle>
        </DialogHeader>

        <div className="space-y-4">
          <div className="space-y-2">
            <Label htmlFor="expiry-date">Date and time</Label>
            <Input
              id="expiry-date"
              type="datetime-local"
              min={fieldValue(opened)}
              max="9999-12-31T23:59"
              value={value}
              aria-invalid={refused}
              aria-describedby={refused ? 'expiry-date-error' : undefined}
              onChange={(event) => {
                setValue(event.target.value)
                setRefused(false)
              }}
            />
            {refused && (
              <p
                id="expiry-date-error"
                role="alert"
                className="text-xs text-danger"
              >
                Choose a date and time in the future.
              </p>
            )}
          </div>

          {expiresAt > opened && (
            <div className="flex items-start gap-2 rounded-xl border border-border bg-muted/30 p-3">
              <CalendarIcon className="mt-0.5 h-4 w-4 shrink-0 text-muted-foreground" />
              <p className="text-pretty text-sm text-muted-foreground">
                {action === 'DELETE'
                  ? 'The file is permanently deleted on '
                  : 'The file becomes private on '}
                {format(expiresAt, 'PPPP')}{' '}
                <span className="whitespace-nowrap">
                  {format(expiresAt, 'p')}
                </span>
              </p>
            </div>
          )}
        </div>

        <DialogFooter className="mt-6">
          <Button
            variant="outline"
            onClick={() => onOpenChange(false)}
            disabled={isLoading}
          >
            Cancel
          </Button>
          <Button onClick={handleConfirm} disabled={isLoading}>
            {isLoading ? (
              <>
                <Loader2 className="h-4 w-4 animate-spin" />
                Setting…
              </>
            ) : (
              'Set expiration'
            )}
          </Button>
        </DialogFooter>
      </DialogContent>
    </Dialog>
  )
}
