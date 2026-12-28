import { type Ref, useEffect, useImperativeHandle } from 'react'

import type { LibraryFilters } from '@/lib/library/contract'
import type { Narrowing } from '@/lib/library/narrowing'

import { useFindChoice } from './find-choice'
import { FindList } from './find-list'

/** What the list tells the library's field about itself. */
export interface SuggestionState {
  /** Whether the list is showing. */
  expanded: boolean
  /** The row the keys are on. */
  active?: string
}

/** What the library's field asks of its list from the keyboard. */
export interface SuggestionControls {
  /** Moves the choice. False when there's no list to move in. */
  move: (step: 1 | -1) => boolean
  /** Runs the chosen row. False when none is chosen: Enter is the field's. */
  run: () => boolean
}

/**
 * What typed words could mean in the library besides file names, listed under
 * its search field: a filter or a folder, and what a link or other text that
 * is no search can become. The grid below already shows the matching files;
 * a row to search every file shows when a folder or filter keeps some out.
 */
export function LibrarySuggestions({
  listId,
  controlsRef,
  onState,
  ...options
}: {
  query: string
  filters: LibraryFilters
  listId: string
  controlsRef: Ref<SuggestionControls>
  onState: (state: SuggestionState) => void
  close: (restoreFocus?: boolean) => void
  leaving: () => void
  narrow: (changes: Narrowing) => void
}) {
  const choice = useFindChoice(listId, { ...options, place: 'library' })
  const { find, reset } = choice
  const expanded =
    find.groups.length > 0 ||
    find.reason === 'secret' ||
    Boolean(find.linkNoted)
  const active = expanded ? choice.active : undefined
  const activeId = expanded ? choice.activeId : undefined
  useImperativeHandle(controlsRef, () => ({
    move: (step) => {
      if (!expanded || !find.choosable.length) return false
      choice.move(step)
      return true
    },
    run: () => {
      if (!active || find.busy) return false
      void active.run()
      return true
    },
  }))
  // The field above owns the combobox's aria state, but this list loads on
  // demand with its own search, so it reports what it shows once committed.
  useEffect(
    () => onState({ expanded, active: activeId }),
    [onState, expanded, activeId]
  )
  useEffect(() => () => onState({ expanded: false }), [onState])
  // New words start from the field again, not from a row among the old ones.
  useEffect(() => reset(), [options.query, reset])

  return (
    <>
      {expanded && (
        <FindList
          choice={choice}
          className="absolute left-0 top-[calc(100%+8px)] z-40 max-h-[min(24rem,calc(100dvh-16rem))] w-full rounded-2xl border border-border bg-overlay shadow-xl shadow-black/20 animate-in fade-in-0 slide-in-from-top-1 dark:shadow-black/60"
        />
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {find.announcement}
      </p>
    </>
  )
}
