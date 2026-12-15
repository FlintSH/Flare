'use client'

import { type ReactNode, useEffect, useId, useState } from 'react'

import { Check, Loader2, Search } from 'lucide-react'

import { Avatar, AvatarFallback, AvatarImage } from '@/components/ui/avatar'
import { Input } from '@/components/ui/input'

import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { useAccountQuery } from '@/hooks/use-account-query'

import { PEOPLE_SEARCH, type Person, initials } from './people'

type Standing = {
  /** Already chosen: shown with a tick, and can't be picked again. */
  chosen?: boolean
  /** Why this person can't be picked, in place of their email. */
  refusal?: string | null
}

/**
 * Finds accounts by name or email, a few at a time, and hands the one picked
 * to `onPick`. The arrows move through the list and Enter picks, without
 * leaving the field. Listing accounts needs the "View users" permission.
 */
export function PersonSearch({
  label,
  onPick,
  standing,
  pendingId,
  empty,
}: {
  /** What the field is for, read to screen readers. */
  label: string
  onPick: (person: Person) => void
  standing?: (person: Person) => Standing
  /** The person whose pick is being saved. */
  pendingId?: string | null
  /** What to offer when nobody matches what was typed. */
  empty?: (query: string) => ReactNode
}) {
  const listId = useId()
  const [text, setText] = useState('')
  const [query, setQuery] = useState('')
  const [active, setActive] = useState<string | null>(null)
  useEffect(() => {
    const timer = setTimeout(() => setQuery(text.trim()), 200)
    return () => clearTimeout(timer)
  }, [text])
  const found = useAccountQuery<{ data?: Person[] }>(
    PEOPLE_SEARCH,
    `/api/users?${new URLSearchParams({ search: query, page: '1', limit: '8' })}`,
    {
      whole: true,
      fallback: 'Couldn’t search people.',
      placeholderData: (previous) => previous,
    }
  )
  const people = found.data?.data ?? []
  const state = (person: Person) => standing?.(person) ?? {}
  const pickable = people.filter((person) => {
    const { chosen, refusal } = state(person)
    return !chosen && !refusal
  })
  // The first person who can be picked, until the arrows choose another.
  const activeId = pickable.some((person) => person.id === active)
    ? active
    : (pickable[0]?.id ?? null)
  const busy = Boolean(pendingId)
  // The list answers what is typed now: not an earlier search still on
  // screen while this one loads.
  const answered = query === text.trim() && !found.isPlaceholderData

  function step(by: 1 | -1) {
    if (!pickable.length) return
    const at = pickable.findIndex((person) => person.id === activeId)
    const next = pickable[(at + by + pickable.length) % pickable.length]
    setActive(next.id)
    document
      .getElementById(`${listId}-${next.id}`)
      ?.scrollIntoView({ block: 'nearest' })
  }

  return (
    <div>
      <div className="relative border-b border-border/60 p-2">
        <Search
          className="pointer-events-none absolute left-5 top-1/2 h-4 w-4 -translate-y-1/2 text-muted-foreground"
          aria-hidden="true"
        />
        <Input
          autoFocus
          role="combobox"
          aria-label={label}
          aria-expanded
          aria-controls={listId}
          aria-autocomplete="list"
          aria-activedescendant={activeId ? `${listId}-${activeId}` : undefined}
          autoComplete="off"
          spellCheck={false}
          maxLength={200}
          placeholder="Name or email…"
          className="pl-9"
          value={text}
          onChange={(event) => setText(event.target.value)}
          onKeyDown={(event) => {
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              step(event.key === 'ArrowDown' ? 1 : -1)
            } else if (event.key === 'Enter') {
              // Never the form this sits in.
              event.preventDefault()
              const person = pickable.find((item) => item.id === activeId)
              if (person && !busy && answered) onPick(person)
            }
          }}
        />
      </div>
      <div
        id={listId}
        role="listbox"
        aria-label="People"
        aria-busy={found.isFetching}
        ref={scrollFadeRef}
        className="scroll-fade max-h-64 overflow-y-auto overscroll-contain p-1"
      >
        {people.map((person) => {
          const { chosen, refusal } = state(person)
          const disabled = Boolean(chosen || refusal) || busy
          return (
            <div
              key={person.id}
              id={`${listId}-${person.id}`}
              role="option"
              aria-selected={person.id === activeId}
              aria-disabled={disabled}
              onPointerMove={() => {
                if (!chosen && !refusal) setActive(person.id)
              }}
              onClick={() => {
                if (!disabled) onPick(person)
              }}
              className={cn(
                'flex min-h-11 items-center gap-3 rounded-lg px-2 py-1.5 text-sm',
                disabled ? 'cursor-default' : 'cursor-pointer',
                (chosen || refusal) && 'text-muted-foreground',
                person.id === activeId && 'bg-accent'
              )}
            >
              <Avatar className="h-7 w-7 text-xs">
                <AvatarImage src={person.image || undefined} alt="" />
                <AvatarFallback>{initials(person.name)}</AvatarFallback>
              </Avatar>
              <span className="min-w-0 flex-1">
                <span className="block truncate font-semibold">
                  {person.name}
                </span>
                <span className="block truncate text-xs text-muted-foreground">
                  {refusal || person.email}
                </span>
              </span>
              {person.id === pendingId ? (
                <Loader2
                  className="h-4 w-4 shrink-0 animate-spin text-muted-foreground"
                  aria-label="Saving"
                />
              ) : (
                chosen && (
                  <Check
                    className="h-4 w-4 shrink-0 text-muted-foreground"
                    aria-label="Already added"
                  />
                )
              )}
            </div>
          )
        })}
        {found.isPending && (
          <p role="status" className="p-3 text-sm text-muted-foreground">
            Searching…
          </p>
        )}
        {found.isError && (
          <p role="alert" className="p-3 text-sm text-destructive">
            {found.error.message}
          </p>
        )}
        {found.isSuccess && people.length === 0 && (
          <div className="space-y-2 p-3 text-sm text-muted-foreground">
            <p role="status">No matching people. Try another name or email.</p>
            {query && empty?.(query)}
          </div>
        )}
      </div>
    </div>
  )
}
