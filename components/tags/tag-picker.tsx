'use client'

import {
  type KeyboardEvent as ReactKeyboardEvent,
  type ReactNode,
  useEffect,
  useEffectEvent,
  useRef,
  useState,
} from 'react'

import { Plus, Tag } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

import { nameKey, normalizeName } from '@/lib/library/names'
import { TAG_NAME_MAX_LENGTH } from '@/lib/tags/schema'
import type { TagView } from '@/lib/tags/schema'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { usePermissions } from '@/hooks/use-permissions'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'
import { createTag, useTags } from '@/hooks/use-tags'

/**
 * Arrow keys for a picker, on the element that holds its field and rows: Down
 * and Up move through them, Home and End jump from a row, and a letter typed
 * on a row carries on in the field.
 */
function pickerKeys(event: ReactKeyboardEvent<HTMLElement>) {
  if (event.defaultPrevented || event.altKey || event.ctrlKey || event.metaKey)
    return
  const target = event.target as HTMLElement
  const onField = target instanceof HTMLInputElement
  const stops = [
    ...event.currentTarget.querySelectorAll<HTMLElement>('input, button'),
  ].filter((stop) => !stop.matches(':disabled'))
  const at = stops.indexOf(target)
  const move = (to: number) => {
    const stop = stops[to]
    if (!stop) return
    event.preventDefault()
    stop.focus()
  }
  switch (event.key) {
    case 'ArrowDown':
      return move(at + 1)
    case 'ArrowUp':
      return move(at - 1)
    case 'Home':
      return onField ? undefined : move(0)
    case 'End':
      return onField ? undefined : move(stops.length - 1)
    default:
      if (!onField && event.key.length === 1 && event.key !== ' ')
        stops.find((stop) => stop instanceof HTMLInputElement)?.focus()
  }
}

/**
 * Holds a picker's field and rows, and moves between them with the arrow
 * keys. The tag and folder pickers share it.
 */
export function PickerFrame({
  className,
  onEscape,
  children,
}: {
  className?: string
  /**
   * Undoes what is being typed, a new name or a search, when Escape is
   * pressed in the picker. While it is given, Escape does that and nothing
   * else: the popover or dialog around the picker stays open.
   */
  onEscape?: (() => void) | null
  children: ReactNode
}) {
  const frame = useRef<HTMLDivElement>(null)
  const undo = useEffectEvent(() => onEscape?.())
  const holdsEscape = !!onEscape
  useEffect(() => {
    if (!holdsEscape) return
    const onKeyDown = (event: KeyboardEvent) => {
      if (
        event.key !== 'Escape' ||
        !(event.target instanceof Node) ||
        !frame.current?.contains(event.target)
      )
        return
      event.stopPropagation()
      // Escape that ends a composition belongs to the keyboard.
      if (!event.isComposing) undo()
    }
    // On the window, in the capture phase: before the popover or dialog
    // around the picker, which closes on an Escape that reaches the document.
    window.addEventListener('keydown', onKeyDown, true)
    return () => window.removeEventListener('keydown', onKeyDown, true)
  }, [holdsEscape])
  return (
    <div ref={frame} className={className} onKeyDown={pickerKeys}>
      {children}
    </div>
  )
}

type PickedTag = Pick<TagView, 'id' | 'name'>

export type TagPickerProps = {
  /** The ids of the tags that are ticked. */
  value: readonly string[]
  /** The ids after a tag is ticked, unticked or created. */
  onChange?: (ids: string[]) => void
  /**
   * One tag was ticked or created (`add`) or unticked (`remove`). A promise
   * keeps the list busy until it settles, and a rejection shows its message.
   */
  onToggle?: (tag: PickedTag, action: 'add' | 'remove') => void | Promise<void>
  /** Tags on only part of what is being edited: a dash, ticked by a click. */
  partial?: readonly string[]
  /** What the end of a tag's row says, such as how many files have it. */
  detail?: (tag: TagView) => ReactNode
  /** The most tags that can be ticked. */
  limit?: number
  /** Whether a new name can be created. The role's `tags.manage` by default. */
  canCreate?: boolean
  disabled?: boolean
  /** Whether the field takes focus when the picker appears. Default true. */
  autoFocus?: boolean
  /** False while what the ticks describe is still loading: no rows yet. */
  ready?: boolean
  /** Shown at the top of the list, for the caller's own loading or errors. */
  notice?: ReactNode
  /** Called as a change starts saving and again once it has settled. */
  onBusyChange?: (busy: boolean) => void
  className?: string
  /** For the scrolling list, such as another maximum height. */
  listClassName?: string
}

/**
 * Tags to tick, with one field that finds a tag or creates it. Enter on a new
 * name creates the tag and ticks it, and the list stays open for the next.
 * Sits in a popover, a dialog or a page as it is.
 */
export function TagPicker({
  value,
  onChange,
  onToggle,
  partial,
  detail,
  limit,
  canCreate: mayCreate,
  disabled = false,
  autoFocus = true,
  ready = true,
  notice,
  onBusyChange,
  className,
  listClassName,
}: TagPickerProps) {
  const lifetime = useRequestLifetime()
  const { can } = usePermissions()
  const {
    tags,
    loading,
    error: loadError,
    reload,
    changed,
    add: addToList,
  } = useTags()
  const [search, setSearch] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const [announcement, setAnnouncement] = useState('')
  const canCreate = mayCreate ?? can('tags.manage')
  const field = canCreate ? 'Find or create a tag' : 'Find a tag'
  const ticked = new Set(value)
  const dashed = new Set(partial)
  const full = limit !== undefined && value.length >= limit
  const usable = ready && !loading && !loadError && !disabled
  // Names compare as they are stored, so the list and Create agree.
  const name = normalizeName(search)
  const searchKey = nameKey(name)
  const matching = tags.filter((tag) =>
    // react-doctor-disable-next-line react-doctor/js-set-map-lookups -- substring match on one string, not an array lookup
    nameKey(tag.name).includes(searchKey)
  )
  const exact = tags.find((tag) => nameKey(tag.name) === searchKey)

  /** Busy and error handling shared by ticking and creating. */
  const run = async (
    fallback: string,
    work: (signal: AbortSignal) => Promise<void>
  ) => {
    const { signal } = lifetime.current
    if (signal.aborted || busy || !usable) return
    setBusy(true)
    onBusyChange?.(true)
    setError('')
    try {
      await work(signal)
    } catch (failure) {
      if (!signal.aborted)
        setError(failure instanceof Error ? failure.message : fallback)
    }
    if (signal.aborted) return
    setBusy(false)
    onBusyChange?.(false)
  }

  const apply = async (
    tag: PickedTag,
    action: 'add' | 'remove',
    signal: AbortSignal
  ) => {
    onChange?.(
      action === 'add'
        ? [...value.filter((id) => id !== tag.id), tag.id]
        : value.filter((id) => id !== tag.id)
    )
    await onToggle?.(tag, action)
    if (!signal.aborted)
      setAnnouncement(`${tag.name} ${action === 'add' ? 'added' : 'removed'}.`)
  }

  const toggle = (tag: TagView) => {
    const on = ticked.has(tag.id) && !dashed.has(tag.id)
    if (!on && full) return
    void run('Couldn’t update tags. Try again.', (signal) =>
      apply(tag, on ? 'remove' : 'add', signal)
    )
  }

  /** Enter in the field, or the Create row: the named tag, made if needed. */
  const add = () => {
    if (!name) return
    if (exact ? ticked.has(exact.id) && !dashed.has(exact.id) : !canCreate) {
      // Already ticked, or a name this role can't create: nothing to add.
      if (exact) setSearch('')
      return
    }
    if (full) return
    void run('Couldn’t create this tag. Try again.', async (signal) => {
      const tag = exact ?? (await createTag(name, signal))
      if (signal.aborted) return
      // Listed from the answer before it is ticked, so its row and name are
      // there to show whether or not the lists load again.
      if (!exact) {
        addToList(tag)
        void changed()
      }
      await apply(tag, 'add', signal)
      if (!signal.aborted) setSearch('')
    })
  }

  return (
    <PickerFrame
      className={cn('space-y-2', className)}
      // Escape first takes back the name being typed.
      onEscape={search ? () => setSearch('') : null}
    >
      <Input
        autoFocus={autoFocus}
        aria-label={field}
        placeholder={`${field}…`}
        enterKeyHint="done"
        value={search}
        onChange={(event) => setSearch(event.target.value)}
        onKeyDown={(event) => {
          if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
          // Never the form around the picker: Enter adds the tag.
          event.preventDefault()
          add()
        }}
        maxLength={TAG_NAME_MAX_LENGTH}
        // Read-only rather than disabled while saving, so focus stays here
        // for the next name.
        readOnly={busy}
        disabled={disabled}
      />
      <div
        ref={scrollFadeRef}
        role="group"
        aria-label="Tags"
        aria-busy={busy || loading}
        className={cn(
          'scroll-fade max-h-64 space-y-1 overflow-y-auto overscroll-contain',
          listClassName
        )}
      >
        {notice}
        <TagRows
          state={listState(loading, loadError, ready)}
          onRetry={() => void reload()}
        >
          {matching.map((tag) => {
            const on = ticked.has(tag.id)
            const mixed = on && dashed.has(tag.id)
            return (
              <TagRow
                key={tag.id}
                name={tag.name}
                checked={mixed ? 'mixed' : on}
                disabled={busy || disabled || ((!on || mixed) && full)}
                detail={detail?.(tag)}
                onToggle={() => toggle(tag)}
              />
            )
          })}
          {!disabled && (
            <ListEnd
              name={name}
              noTags={!tags.length}
              noMatches={!matching.length}
              exists={!!exact}
              canCreate={canCreate}
              disabled={busy || full}
              onCreate={add}
            />
          )}
        </TagRows>
      </div>
      {full && (
        <p className="px-2 text-xs text-muted-foreground">
          Choose up to {limit} {limit === 1 ? 'tag' : 'tags'}.
        </p>
      )}
      {error && (
        <p role="alert" className="px-2 text-sm text-destructive">
          {error}
        </p>
      )}
      <p className="sr-only" role="status">
        {announcement}
      </p>
    </PickerFrame>
  )
}

/** `waiting`: the tags are listed, but not yet what the ticks describe. */
type ListState = 'loading' | 'failed' | 'waiting' | 'ready'

function listState(
  loading: boolean,
  failed: boolean,
  ready: boolean
): ListState {
  if (loading) return 'loading'
  if (failed) return 'failed'
  return ready ? 'ready' : 'waiting'
}

/** The list's content: the tags once they are known, or why they aren't. */
function TagRows({
  state,
  onRetry,
  children,
}: {
  state: ListState
  onRetry: () => void
  children: ReactNode
}) {
  if (state === 'loading')
    return <p className="p-3 text-sm text-muted-foreground">Loading tags…</p>
  if (state === 'failed')
    return (
      <Button type="button" variant="outline" onClick={onRetry}>
        Retry loading tags
      </Button>
    )
  return state === 'ready' ? children : null
}

function TagRow({
  name,
  checked,
  disabled,
  detail,
  onToggle,
}: {
  name: string
  checked: boolean | 'mixed'
  disabled: boolean
  detail: ReactNode
  onToggle: () => void
}) {
  return (
    <button
      type="button"
      role="checkbox"
      aria-checked={checked}
      // Not `disabled`, which would drop the focus of the row just ticked.
      aria-disabled={disabled || undefined}
      onClick={() => {
        if (!disabled) onToggle()
      }}
      className="flex w-full items-center gap-3 rounded-lg px-2 py-2.5 text-left text-sm hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring aria-disabled:cursor-default aria-disabled:opacity-60 aria-disabled:hover:bg-transparent [@media(pointer:coarse)]:min-h-11"
    >
      {/* Drawn like the native checkboxes (app/globals.css): a
          3:1 outline when off, and the same filled tick and dash. */}
      <span
        aria-hidden="true"
        className={cn(
          'flex h-4 w-4 shrink-0 items-center justify-center rounded-[0.3rem] border border-control',
          checked && 'border-primary bg-primary'
        )}
      >
        {checked && (
          <span
            className={cn(
              'h-2.5 w-2.5 bg-primary-foreground',
              checked === true
                ? '[clip-path:polygon(14%_44%,0_65%,50%_100%,100%_16%,80%_0%,43%_62%)]'
                : '[clip-path:inset(42%_12%)]'
            )}
          />
        )}
      </span>
      <span className="min-w-0 flex-1 truncate font-medium">{name}</span>
      {detail && (
        <span className="text-xs tabular-nums text-muted-foreground">
          {detail}
        </span>
      )}
    </button>
  )
}

/** What ends the list: creating the typed name, or why nothing is listed. */
function ListEnd({
  name,
  noTags,
  noMatches,
  exists,
  canCreate,
  disabled,
  onCreate,
}: {
  name: string
  noTags: boolean
  noMatches: boolean
  exists: boolean
  canCreate: boolean
  disabled: boolean
  onCreate: () => void
}) {
  if (name && !exists && canCreate)
    return (
      <Button
        type="button"
        variant="ghost"
        // On the rows' columns: the plus over the checkboxes.
        className="h-auto w-full justify-start gap-3 whitespace-normal rounded-lg px-2 py-2.5 text-left font-normal [@media(pointer:coarse)]:min-h-11"
        disabled={disabled}
        onClick={onCreate}
      >
        <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
        <span className="min-w-0 break-words">Create “{name}”</span>
      </Button>
    )
  if (noTags && canCreate)
    return (
      <div className="px-2 py-5 text-center text-sm text-muted-foreground">
        <Tag className="mx-auto mb-2 h-5 w-5" aria-hidden="true" />
        Name your first tag.
      </div>
    )
  if (noMatches)
    return (
      <p className="p-3 text-sm text-muted-foreground">
        {noTags ? 'No tags yet.' : 'No matching tags.'}
      </p>
    )
  return null
}
