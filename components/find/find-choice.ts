import { useCallback, useState } from 'react'

import { type FindOptions, useFind } from './use-find'

/** The id of a row's option, for the field's `aria-activedescendant`. */
export const optionId = (list: string, index: number) => `${list}-${index}`

/**
 * A search and the row the keys are on. The overlay starts on its first row,
 * so Enter opens the best match. The library's field starts on none, so Enter
 * keeps the words as the library's search. An arrow key picks any other row.
 * `start` is chosen as soon as the list has it.
 */
export function useFindChoice(
  id: string,
  options: FindOptions,
  start?: string
) {
  const find = useFind(options)
  const overlay = options.place === 'overlay'
  const [picked, setPicked] = useState(start)
  const rows = find.choosable
  const chosen = rows.find((row) => row.value === picked)
  const active = chosen ?? (overlay ? rows[0] : undefined)
  const reset = useCallback(() => setPicked(undefined), [])
  const move = (step: 1 | -1) => {
    if (!rows.length) return
    const at = active ? rows.indexOf(active) : -1
    if (overlay)
      return setPicked(rows[(at + step + rows.length) % rows.length].value)
    // From the field: down into the list, and up out of it again.
    const next = at + step
    setPicked(
      next < 0 ? undefined : rows[Math.min(next, rows.length - 1)].value
    )
  }
  // Options are numbered across every group, including stale rows that
  // the keys skip. The list and the field need the same selection.
  const activeId =
    active &&
    optionId(
      id,
      find.rows.findIndex((row) => row.value === active.value)
    )
  return {
    id,
    find,
    overlay,
    active,
    activeId,
    /** A row was chosen with the arrows or the pointer, not just offered. */
    picked: Boolean(chosen),
    pick: setPicked,
    /** Back to where the list starts, for new words. */
    reset,
    move,
  }
}

export type FindChoice = ReturnType<typeof useFindChoice>
