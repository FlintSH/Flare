'use client'

import { type KeyboardEvent, useEffect, useRef, useState } from 'react'

import { ExpiryModal } from '@/components/dashboard/library-dialogs'
import type { ExpiryOutcome } from '@/components/file/sheet/row-helpers'
import { Row, Segments, rowTextClassName } from '@/components/file/sheet/rows'
import { Button } from '@/components/ui/button'

import { EXPIRY_EFFECTS, allows } from '@/lib/permissions/actions'
import {
  RELATIVE_EXPIRATIONS,
  type RelativeExpiration,
} from '@/lib/uploads/choices'
import { expirationDate } from '@/lib/uploads/defaults'
import { cn } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'
import { useReturnFocus } from '@/hooks/use-return-focus'

/**
 * What expiring does, chosen before or after the time: the outcome already
 * set, or the one this account may choose. A set expiry keeps its outcome
 * chosen, even one the role may no longer pick; a new one starts on what
 * the role may.
 */
function startingOutcome(
  expires: Date | null,
  saved: ExpiryOutcome,
  canAct: (action: ExpiryOutcome) => boolean
): ExpiryOutcome {
  if (expires || canAct(saved)) return saved
  return saved === 'DELETE' ? 'SET_PRIVATE' : 'DELETE'
}

/**
 * The Expires row, for one file or for several: what it says now, and under
 * it the outcome and the times to choose from.
 */
export function ExpiryRow({
  expires,
  outcome,
  pending,
  summary,
  saving,
  locked,
  save,
}: {
  /** The deadline set, the same on every file; null without one or when they differ. */
  expires: Date | null
  /** What that deadline does; what a new one does unless another is chosen. */
  outcome: ExpiryOutcome
  /** Something expires, so Never has a deadline to remove. */
  pending: boolean
  /** What the row says now. */
  summary: string
  /** An expiry change is saving. */
  saving: boolean
  /** Any change is saving: the controls wait. */
  locked: boolean
  /** Sets the deadline with what it does, or removes it; true once saved. */
  save: (
    at: Date | null,
    outcome: ExpiryOutcome
  ) => Promise<boolean | undefined>
}) {
  const { user } = usePermissions()
  const [pickingDate, setPickingDate] = useState(false)
  const [choosingExpiry, setChoosingExpiry] = useState(false)
  const canAct = (action: ExpiryOutcome) => allows(user, EXPIRY_EFFECTS[action])
  const savedThen = startingOutcome(expires, outcome, canAct)
  // An outcome chosen in the choices lasts while they're open: closing them
  // without saving drops it, and a save shows what was saved.
  const [picked, setPicked] = useState(savedThen)
  const then = choosingExpiry ? picked : savedThen
  // A new outcome for the deadline already set waits for Save.
  const unsaved = choosingExpiry && expires !== null && then !== outcome
  // Closing the choices puts focus back on Change; after a save, once it
  // has finished, as Change waits (disabled) while one runs.
  const [opener, returnFocus] = useReturnFocus(!locked && !pickingDate)
  const closeExpiry = () => {
    setChoosingExpiry(false)
    returnFocus()
  }
  // Esc in the open choices, or on the button that opened them, closes the
  // choices and nothing else. Not while a choice saves.
  const closeOnEscape = (event: KeyboardEvent<HTMLElement>) => {
    if (event.key !== 'Escape' || !choosingExpiry) return
    event.stopPropagation()
    if (!locked) closeExpiry()
  }
  const choose = async (value: string) => {
    if (value === 'custom') return ExpiryModal.show(() => setPickingDate(true))
    if (value === 'never' && !pending) return closeExpiry()
    // Counted as uploads count it (a calendar month, not 30 days).
    const at =
      value === 'never'
        ? null
        : expirationDate(value as RelativeExpiration, new Date())
    if (value !== 'never' && !at) return
    // The choices stay open if it didn't save.
    if (await save(at ? new Date(at) : null, then)) closeExpiry()
  }
  const toggle = async () => {
    // Save keeps the choices open if it didn't save.
    if (unsaved) {
      if (await save(expires, then)) closeExpiry()
      return
    }
    if (choosingExpiry) return closeExpiry()
    setPicked(savedThen)
    setChoosingExpiry(true)
    // Where a click leaves the focus elsewhere, so Esc closes the choices.
    opener.current?.focus()
  }

  return (
    <>
      <Row
        label="Expires"
        busy={saving}
        // The choices open in place under the row, across the sheet, so
        // nothing covers the rows and actions below.
        below={
          choosingExpiry && (
            <ExpiryChoices
              locked={locked}
              then={then}
              pending={pending}
              canAct={canAct}
              onPick={setPicked}
              onChoose={(value) => void choose(value)}
              onKeyDown={closeOnEscape}
            />
          )
        }
      >
        <div className={cn(rowTextClassName, 'gap-1')}>
          <span
            className={cn(
              'flex-1',
              pending ? 'text-foreground' : 'text-muted-foreground'
            )}
          >
            {summary}
          </span>
          <Button
            ref={opener}
            variant="ghost"
            size="sm"
            className="h-8"
            disabled={locked}
            aria-expanded={choosingExpiry}
            // Part of the open choices: what holds the row keeps Esc for them.
            data-inline-editor={choosingExpiry ? '' : undefined}
            onKeyDown={closeOnEscape}
            onClick={() => void toggle()}
          >
            {/* Save while a new outcome waits for the deadline already set. */}
            {!choosingExpiry ? 'Change' : unsaved ? 'Save' : 'Done'}
          </Button>
        </div>
      </Row>
      {pickingDate && (
        <ExpiryModal
          isOpen
          onOpenChange={setPickingDate}
          onConfirm={async (date, action) => {
            // The dialog's answer is the whole choice: once saved, the sheet
            // shows it and closes its editor, so Done can't save an older
            // outcome. If it isn't saved, the dialog stays with the date.
            const chosen = (action as ExpiryOutcome | undefined) ?? then
            if (!(await save(date, chosen)))
              throw new Error('Couldn’t save the expiration.')
            setPicked(chosen)
            setPickingDate(false)
            closeExpiry()
          }}
          initialDate={expires}
          initialAction={then as never}
        />
      )}
    </>
  )
}

/** The outcome and the times to choose from, open under the Expires row. */
function ExpiryChoices({
  locked,
  then,
  pending,
  canAct,
  onPick,
  onChoose,
  onKeyDown,
}: {
  locked: boolean
  then: ExpiryOutcome
  pending: boolean
  canAct: (action: ExpiryOutcome) => boolean
  onPick: (action: ExpiryOutcome) => void
  onChoose: (value: string) => void
  onKeyDown: (event: KeyboardEvent<HTMLElement>) => void
}) {
  // The choices open in full view, above the footer pinned under them.
  const expiryChoices = useRef<HTMLDivElement>(null)
  useEffect(() => {
    expiryChoices.current?.scrollIntoView({ block: 'nearest' })
  }, [])
  return (
    <div
      ref={expiryChoices}
      data-inline-editor
      onKeyDown={onKeyDown}
      className="scroll-mb-24 space-y-3 rounded-lg bg-muted/40 p-3 dark:bg-muted/20"
    >
      <div className="border-b border-border/60 pb-3">
        <Segments
          label="When it expires"
          value={then}
          disabled={locked}
          options={[
            {
              value: 'DELETE',
              label: 'Then delete',
              disabled: !canAct('DELETE'),
            },
            {
              value: 'SET_PRIVATE',
              label: 'Then make private',
              disabled: !canAct('SET_PRIVATE'),
            },
          ]}
          // Chosen with the time it goes with: a time saves both,
          // and Done keeps it for the deadline already set.
          onChange={onPick}
        />
      </div>
      <div className="grid grid-cols-3 gap-1">
        {[
          { value: 'never', label: 'Never' },
          ...RELATIVE_EXPIRATIONS,
          { value: 'custom', label: 'Date…' },
        ].map(({ value, label }) => (
          <Button
            key={value}
            variant={value === 'never' && !pending ? 'secondary' : 'outline'}
            size="sm"
            className="h-8"
            disabled={locked || (value !== 'never' && !canAct(then))}
            onClick={() => onChoose(value)}
          >
            {label}
          </Button>
        ))}
      </div>
    </div>
  )
}
