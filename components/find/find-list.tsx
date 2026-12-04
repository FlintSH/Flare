import { useCallback, useEffect, useRef, useState } from 'react'

import { ShieldAlert } from 'lucide-react'

import { cn } from '@/lib/utils'

import type { Find, FindRow } from './use-find'

/** The id of a row's option, for the field's `aria-activedescendant`. */
export const optionId = (
  list: string,
  find: Find,
  value: string | undefined
) =>
  value === undefined
    ? undefined
    : `${list}-${find.rows.findIndex((row) => row.value === value)}`

/**
 * Which row the keys are on. The overlay starts on its first row, so Enter
 * opens the best match. The library's field starts on none, so Enter keeps
 * the words as the library's search, unless the words are a filter's whole
 * name: then it starts on that filter. An arrow key picks any other row.
 */
export function useChoice(find: Find, startOnFirst: boolean) {
  const [picked, setPicked] = useState<string | undefined>(undefined)
  const rows = find.choosable
  const chosen = rows.find((row) => row.value === picked)
  const active = chosen ?? (startOnFirst ? rows[0] : undefined)
  const reset = useCallback(() => setPicked(undefined), [])
  const move = (step: 1 | -1) => {
    if (!rows.length) return
    const at = active ? rows.indexOf(active) : -1
    if (startOnFirst)
      return setPicked(rows[(at + step + rows.length) % rows.length].value)
    // From the field: down into the list, and up out of it again.
    const next = at + step
    setPicked(
      next < 0 ? undefined : rows[Math.min(next, rows.length - 1)].value
    )
  }
  return {
    active,
    /** A row was chosen with the arrows or the pointer, not just offered. */
    picked: Boolean(chosen),
    pick: setPicked,
    /** Back to where the list starts, for new words. */
    reset,
    move,
  }
}

/** The rows of a search, grouped, with the notes that explain an empty list. */
export function FindList({
  find,
  id,
  active,
  onPick,
  nothingFound = true,
  className,
}: {
  find: Find
  id: string
  /** The row the keys are on. */
  active: string | undefined
  /** The pointer moved onto a row. */
  onPick: (value: string) => void
  /** Whether to say that nothing matched (the library's grid says so itself). */
  nothingFound?: boolean
  className?: string
}) {
  const list = useRef<HTMLDivElement>(null)
  // The row the keys are on stays in view.
  useEffect(() => {
    list.current
      ?.querySelector('[aria-selected="true"]')
      ?.scrollIntoView({ block: 'nearest' })
  }, [active])
  let index = 0
  return (
    <div
      ref={list}
      id={id}
      role="listbox"
      aria-label="Results"
      // A press on a row keeps focus, and the caret, in the field.
      onMouseDown={(event) => event.preventDefault()}
      className={cn('overflow-y-auto overscroll-contain p-2', className)}
    >
      {find.reason === 'secret' && (
        <p className="mb-1 flex items-center gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          That looks like a secret, so it wasn’t searched.
        </p>
      )}
      {find.linkNoted && (
        <p className="mb-1 flex items-center gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          That link carries {find.linkNoted}, so it isn’t searched or shortened
          here.
        </p>
      )}
      {/* Never echoes back a secret or a long text. */}
      {nothingFound && find.nothingFound && (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">
          Nothing for “{find.trimmed}”.
        </p>
      )}
      {find.groups.map((group, at) => (
        <div
          key={group.heading}
          role="group"
          aria-labelledby={`${id}-group-${at}`}
        >
          <div
            id={`${id}-group-${at}`}
            className="px-3 pb-1 pt-3 text-[11px] font-medium uppercase tracking-[.14em] text-muted-foreground"
          >
            {group.heading}
          </div>
          {group.state && (
            <div className="px-3 py-2 text-sm text-muted-foreground">
              {group.state}
            </div>
          )}
          {group.rows.map((row) => (
            <Option
              key={row.value}
              id={`${id}-${index++}`}
              row={row}
              selected={row.value === active}
              disabled={find.busy || Boolean(row.stale)}
              onPick={onPick}
            />
          ))}
        </div>
      ))}
    </div>
  )
}

function Option({
  id,
  row,
  selected,
  disabled,
  onPick,
}: {
  id: string
  row: FindRow
  selected: boolean
  disabled: boolean
  onPick: (value: string) => void
}) {
  return (
    <div
      id={id}
      role="option"
      aria-selected={selected}
      aria-disabled={disabled || undefined}
      onPointerMove={() => {
        if (!disabled && !selected) onPick(row.value)
      }}
      onClick={() => {
        if (!disabled) void row.run()
      }}
      className={cn(
        'flex cursor-pointer items-center gap-3 rounded-lg px-3 py-2 text-sm',
        disabled && 'cursor-default opacity-50',
        selected && 'bg-accent text-accent-foreground'
      )}
    >
      <span className="flex h-8 w-8 shrink-0 items-center justify-center overflow-hidden rounded-md border border-border/60 bg-background/60 text-muted-foreground">
        {row.icon}
      </span>
      <span className="min-w-0 flex-1">
        <span className="block truncate font-medium">{row.title}</span>
        {row.meta && (
          <span
            className={cn(
              'block text-xs text-muted-foreground',
              row.whole ? 'text-balance' : 'truncate'
            )}
          >
            {row.meta}
          </span>
        )}
      </span>
    </div>
  )
}
