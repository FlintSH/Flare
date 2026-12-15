import { useEffect, useRef } from 'react'

import { ShieldAlert } from 'lucide-react'

import { cn } from '@/lib/utils'

import type { Find, FindRow } from './use-find'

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
  // Options are numbered across groups, as `optionId` counts them.
  const firsts: number[] = []
  let count = 0
  for (const group of find.groups) {
    firsts.push(count)
    count += group.rows.length
  }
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
      {nothingFound && find.reason === 'link' && !find.linkNoted && (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">
          Web addresses aren’t searched.
        </p>
      )}
      {find.linkNoted && (
        <p className="mb-1 flex items-center gap-2 rounded-lg bg-warning/10 px-3 py-2 text-xs text-warning">
          <ShieldAlert className="h-4 w-4 shrink-0" aria-hidden="true" />
          That link carries {find.linkNoted}, so it wasn’t searched.
        </p>
      )}
      {/* Never echoes back a secret or a long text. */}
      {nothingFound && find.nothingFound && (
        <p className="px-3 py-6 text-center text-sm text-muted-foreground">
          No results for “{find.trimmed}”.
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
            className="px-3 pb-1 pt-3 text-xs font-semibold uppercase tracking-[0.1em] text-muted-foreground"
          >
            {group.heading}
          </div>
          {group.state && (
            <div className="px-3 py-2 text-sm text-muted-foreground">
              {group.state}
            </div>
          )}
          {group.rows.map((row, index) => (
            <Option
              key={row.value}
              id={`${id}-${firsts[at] + index}`}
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
              'mt-0.5 block text-xs text-muted-foreground',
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
