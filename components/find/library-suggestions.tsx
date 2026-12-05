'use client'

import { type Ref, useEffect, useImperativeHandle } from 'react'

import type { LibraryFilters } from '@/lib/library/contract'
import type { Narrowing } from '@/lib/library/narrowing'
import type { InstanceFeatures } from '@/lib/navigation/places'

import { optionId, useChoice } from './find-choice'
import { FindList } from './find-list'
import { useFind } from './use-find'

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
  /** Copies the chosen row's link. */
  copy: () => void
}

/**
 * What typed words could mean in the library besides file names, listed under
 * its search field: a filter or a folder, and what a link or other text that
 * is no search can become. The grid below already shows the matching files;
 * a row to search every file shows when a folder or filter keeps some out.
 */
export function LibrarySuggestions({
  query,
  filters,
  listId,
  controlsRef,
  onState,
  features,
  close,
  leaving,
  narrow,
  onManageTags,
}: {
  query: string
  filters: LibraryFilters
  listId: string
  controlsRef: Ref<SuggestionControls>
  onState: (state: SuggestionState) => void
  features: InstanceFeatures
  close: (restoreFocus?: boolean) => void
  leaving: () => void
  narrow: (changes: Narrowing) => void
  onManageTags: () => void
}) {
  const find = useFind({
    query,
    place: 'library',
    features,
    close,
    leaving,
    narrow,
    filters,
    onManageTags,
  })
  const choice = useChoice(find, false)
  const expanded =
    find.groups.length > 0 ||
    find.reason === 'secret' ||
    Boolean(find.linkNoted)
  const active = expanded ? choice.active : undefined
  const activeId = optionId(listId, find, active?.value)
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
    copy: () => {
      if (active?.copy) void find.copy(active.copy)
    },
  }))
  // The field above owns the combobox's aria state, but this list loads on
  // demand with its own search, so it reports what it shows once committed.
  useEffect(
    // react-doctor-disable-next-line react-doctor/no-pass-data-to-parent, react-doctor/no-pass-live-state-to-parent, react-doctor/no-prop-callback-in-effect -- the list is a lazily loaded chunk; lifting useFind into the field would load it eagerly
    () => onState({ expanded, active: activeId }),
    [onState, expanded, activeId]
  )
  useEffect(() => () => onState({ expanded: false }), [onState])
  // New words start from the field again, not from a row among the old ones.
  const { reset } = choice
  useEffect(() => reset(), [query, reset])

  return (
    <>
      {expanded && (
        <FindList
          find={find}
          id={listId}
          active={active?.value}
          onPick={choice.pick}
          nothingFound={false}
          className="absolute left-0 top-[calc(100%+8px)] z-40 max-h-[min(24rem,calc(100dvh-16rem))] w-full rounded-2xl border border-border bg-overlay shadow-xl shadow-black/20 motion-safe:animate-in motion-safe:fade-in-0 motion-safe:slide-in-from-top-1 dark:shadow-black/60"
        />
      )}
      <p className="sr-only" role="status" aria-live="polite">
        {find.announcement}
      </p>
    </>
  )
}
