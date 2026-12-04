import {
  type ReactNode,
  type Ref,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'

import { endOfDay } from 'date-fns'
import { ChevronDown, ListFilter, Settings2 } from 'lucide-react'

import { Calendar } from '@/components/dashboard/library-dialogs'
import { PermissionGate } from '@/components/roles/permission-gate'
import {
  Popover,
  PopoverAnchor,
  PopoverContent,
  PopoverTrigger,
} from '@/components/ui/popover'

import { fileTypeLabel } from '@/lib/files/file-kind'
import {
  type LibraryFilters,
  UNTAGGED,
  VISIBILITY_FILTERS,
} from '@/lib/library/contract'
import {
  DATE_PRESETS,
  type FilterToken,
  NO_FILTERS,
  type Narrowing,
  activePreset,
  presetRange,
  typeGroups,
  withType,
} from '@/lib/library/narrowing'
import { cn } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'
import { useTags } from '@/hooks/use-tags'

/** How many tags show before "Show all". */
const TAGS_SHOWN = 10

function Choice({
  pressed,
  covered,
  onClick,
  title,
  small,
  ref,
  children,
}: {
  /** `mixed`: part of what the choice covers is chosen. */
  pressed: boolean | 'mixed'
  /** Not chosen itself, and in the results all the same: its kind is. */
  covered?: boolean
  onClick: () => void
  title?: string
  /** One of a choice's parts, under it. */
  small?: boolean
  ref?: Ref<HTMLButtonElement>
  children: ReactNode
}) {
  return (
    <button
      ref={ref}
      type="button"
      data-flare-control=""
      aria-pressed={pressed}
      title={title}
      onClick={onClick}
      className={cn(
        'inline-flex max-w-full items-center gap-1.5 rounded-lg border transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
        small ? 'h-7 px-2 text-xs' : 'h-8 px-2.5 text-sm',
        // The tint is what's in the results; the outline is what was chosen.
        pressed === true
          ? 'border-primary bg-primary/10 font-medium text-foreground'
          : pressed === 'mixed'
            ? 'border-dashed border-primary/70 text-foreground'
            : covered
              ? 'border-transparent bg-primary/10 text-foreground hover:bg-primary/15'
              : 'border-border/70 text-muted-foreground hover:bg-accent hover:text-foreground'
      )}
    >
      <span className="truncate">{children}</span>
    </button>
  )
}

function Section({
  title,
  action,
  children,
}: {
  title: string
  action?: ReactNode
  children: ReactNode
}) {
  return (
    <section aria-label={title} className="space-y-2">
      <div className="flex h-5 items-center justify-between gap-3">
        <h3 className="text-[11px] font-medium uppercase tracking-[.14em] text-muted-foreground">
          {title}
        </h3>
        {action}
      </div>
      <div className="flex flex-wrap gap-1.5">{children}</div>
    </section>
  )
}

const quietButtonClassName =
  'inline-flex items-center gap-1 rounded text-xs text-muted-foreground hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * Every way to narrow the library besides words, in one panel that opens
 * under the search field. A choice made here shows in the field as a token;
 * choosing it again takes it out.
 */
export function FilterPanel({
  open,
  onOpenChange,
  filters,
  fileTypes,
  tokens,
  onNarrow,
  onManageTags,
  anchor,
}: {
  open: boolean
  onOpenChange: (open: boolean) => void
  filters: LibraryFilters
  /** The MIME types a filter can be: the account's, and any chosen. */
  fileTypes: readonly string[]
  /** The filters in effect, as the field shows them. */
  tokens: readonly FilterToken[]
  /** `replace`: the change completes the one before it (a range's end). */
  onNarrow: (changes: Narrowing, replace?: boolean) => void
  onManageTags: () => void
  /** The search field, which the panel opens under. */
  anchor: RefObject<HTMLElement | null>
}) {
  const panel = useRef<HTMLDivElement>(null)
  const kinds = useRef(new Map<string, HTMLButtonElement>())
  const [calendar, setCalendar] = useState(false)
  const [allTags, setAllTags] = useState(false)
  // "Show all" leaves once the rest are shown: the keys go to the first tag
  // it revealed.
  const [revealed, setRevealed] = useState<string>()
  const firstRevealed = useRef<HTMLButtonElement>(null)
  useEffect(() => {
    firstRevealed.current?.focus()
  }, [revealed])
  const { tags, loading: tagsLoading, error: tagsError, reload } = useTags()
  const { can } = usePermissions()
  const count = tokens.length
  const active = count > 0
  // Whether the panel has more below what shows: on a short screen its edge
  // fades there, and stops fading at the end.
  const [more, setMore] = useState(false)
  const scroller = useCallback((area: HTMLDivElement | null) => {
    if (!area || typeof ResizeObserver === 'undefined') return
    const measure = () =>
      setMore(area.scrollHeight - area.scrollTop - area.clientHeight > 1)
    const sizes = new ResizeObserver(measure)
    // Its own height, and the height of what it holds.
    sizes.observe(area)
    if (area.firstElementChild) sizes.observe(area.firstElementChild)
    area.addEventListener('scroll', measure, { passive: true })
    return () => {
      sizes.disconnect()
      area.removeEventListener('scroll', measure)
    }
  }, [])
  // The calendar opens at the end of the panel, which may be below its edge.
  const reveal = useCallback((calendar: HTMLDivElement | null) => {
    calendar?.scrollIntoView({ block: 'nearest' })
  }, [])
  /** Opens or closes the panel, which starts short every time. */
  const show = (next: boolean) => {
    setCalendar(false)
    onOpenChange(next)
  }
  const groups = typeGroups(fileTypes)
  const chosen = (types: readonly string[]) =>
    types.filter((type) => filters.types.includes(type)).length
  // The kinds with a line of their types under them.
  const lines = groups.filter(
    ({ types }) => types.length > 1 && chosen(types) > 0
  )
  const toggleTypes = (types: readonly string[]) =>
    onNarrow({
      types:
        chosen(types) === types.length
          ? filters.types.filter((type) => !types.includes(type))
          : [...new Set([...filters.types, ...types])],
    })
  const now = new Date()
  const preset = activePreset(filters, now)
  const dated = Boolean(filters.dateFrom || filters.dateTo)
  // Dates picked on the calendar, as the field's token names them.
  const picked =
    dated && !preset
      ? tokens.find((token) => token.kind === 'date')?.label
      : undefined
  const range = dated
    ? {
        from: filters.dateFrom ? new Date(filters.dateFrom) : undefined,
        to: filters.dateTo ? new Date(filters.dateTo) : undefined,
      }
    : undefined

  // The chosen tag is always among the ones shown.
  const shownTags = allTags
    ? tags
    : tags.filter((tag, index) => index < TAGS_SHOWN || tag.id === filters.tag)

  return (
    <Popover open={open} onOpenChange={show}>
      <PopoverAnchor virtualRef={anchor as RefObject<HTMLElement>} />
      <PopoverTrigger asChild>
        <button
          type="button"
          aria-label={count ? `Filter, ${count} applied` : 'Filter'}
          className={cn(
            'inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg px-2 text-sm font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring data-[state=open]:bg-accent data-[state=open]:text-foreground sm:px-2.5',
            active && 'text-foreground'
          )}
        >
          <ListFilter
            className={cn('h-4 w-4', active && 'text-primary')}
            aria-hidden="true"
          />
          {/* Where a phone's field has no room for the tokens (the field
              says so), the count stands in for them. */}
          {active && (
            <span className="hidden tabular-nums text-foreground group-data-[crowded]/field:max-sm:inline">
              {count}
            </span>
          )}
          <span className="hidden sm:inline">Filter</span>
        </button>
      </PopoverTrigger>
      <PopoverContent
        ref={panel}
        tabIndex={-1}
        aria-label="Filters"
        align="end"
        sideOffset={8}
        className="flex max-h-[var(--radix-popover-content-available-height)] w-[max(var(--radix-popover-trigger-width),min(23rem,calc(100vw-2rem)))] flex-col p-0"
      >
        {/* What's cut off at the bottom fades out: there is more to scroll.
            What the keys reach, or the calendar opens, stops above the fade. */}
        <div
          ref={scroller}
          data-more={more ? '' : undefined}
          className="min-h-0 flex-1 scroll-pb-10 overflow-y-auto overscroll-contain data-[more]:[mask-image:linear-gradient(to_bottom,#000_calc(100%_-_2.5rem),transparent)]"
        >
          <div>
            <div className="space-y-4 p-4">
              {/* An account with no files has no types to choose from. */}
              {groups.length > 0 && (
                <Section title="Type">
                  {groups.map(({ group, types }) => {
                    const some = chosen(types)
                    return (
                      <Choice
                        key={group}
                        ref={(button) => {
                          if (button) kinds.current.set(group, button)
                          else kinds.current.delete(group)
                        }}
                        pressed={
                          some === types.length ? true : some ? 'mixed' : false
                        }
                        onClick={() => toggleTypes(types)}
                        title={types.length === 1 ? types[0] : undefined}
                      >
                        {group}
                      </Choice>
                    )
                  })}
                  {/* A chosen kind lists its types under it, to come down to some
                of them: PNG, not every image. While it's the whole kind,
                they're all in the results and none is the one chosen. */}
                  {lines.map(({ group, types }) => {
                    const some = chosen(types)
                    const whole = some === types.length
                    return (
                      <div
                        key={group}
                        role="group"
                        aria-label={`${group.replace(/s$/, '')} types`}
                        className="flex w-full flex-wrap items-center gap-1.5 border-l border-border pl-2.5"
                      >
                        {types.map((type) => {
                          const on = !whole && filters.types.includes(type)
                          return (
                            <Choice
                              key={type}
                              small
                              pressed={on}
                              covered={whole}
                              onClick={() => {
                                // From the whole kind, a type is that type alone.
                                if (whole)
                                  return onNarrow({
                                    types: withType(filters.types, type, types),
                                  })
                                toggleTypes([type])
                                // Its line goes with the last of them: the keys
                                // go back to the kind.
                                if (on && some === 1)
                                  kinds.current.get(group)?.focus()
                              }}
                              title={type}
                            >
                              {fileTypeLabel(type)}
                            </Choice>
                          )
                        })}
                      </div>
                    )
                  })}
                </Section>
              )}

              <Section title="Visibility">
                {VISIBILITY_FILTERS.map(({ value, label }) => (
                  <Choice
                    key={value}
                    pressed={filters.visibility.includes(value)}
                    onClick={() =>
                      onNarrow({
                        visibility: filters.visibility.includes(value)
                          ? filters.visibility.filter(
                              (entry) => entry !== value
                            )
                          : [...filters.visibility, value],
                      })
                    }
                  >
                    {label}
                  </Choice>
                ))}
              </Section>

              {/* With no tags yet, the section is its way to make one. */}
              {(tagsLoading ||
                tagsError ||
                tags.length > 0 ||
                can('tags.manage')) && (
                <Section
                  title="Tag"
                  action={
                    <PermissionGate permission="tags.manage">
                      <button
                        type="button"
                        onClick={() => {
                          show(false)
                          onManageTags()
                        }}
                        className={quietButtonClassName}
                      >
                        <Settings2 className="h-3 w-3" aria-hidden="true" />
                        {tags.length ? 'Manage tags' : 'Create a tag'}
                      </button>
                    </PermissionGate>
                  }
                >
                  {shownTags.map((tag) => (
                    <Choice
                      key={tag.id}
                      ref={tag.id === revealed ? firstRevealed : undefined}
                      pressed={filters.tag === tag.id}
                      onClick={() =>
                        onNarrow({
                          tag: filters.tag === tag.id ? null : tag.id,
                        })
                      }
                      title={`${tag.name} · ${tag.fileCount} ${tag.fileCount === 1 ? 'file' : 'files'}`}
                    >
                      {tag.name}
                    </Choice>
                  ))}
                  {tags.length > 0 && (
                    <Choice
                      pressed={filters.tag === UNTAGGED}
                      onClick={() =>
                        onNarrow({
                          tag: filters.tag === UNTAGGED ? null : UNTAGGED,
                        })
                      }
                    >
                      Untagged
                    </Choice>
                  )}
                  {tags.length > shownTags.length && (
                    <button
                      type="button"
                      onClick={() => {
                        setRevealed(
                          tags.find((tag) => !shownTags.includes(tag))?.id
                        )
                        setAllTags(true)
                      }}
                      className={cn(quietButtonClassName, 'h-8 px-1')}
                    >
                      Show all {tags.length}
                    </button>
                  )}
                  {tagsLoading && (
                    <p className="text-sm text-muted-foreground" role="status">
                      Loading tags…
                    </p>
                  )}
                  {tagsError && (
                    <button
                      type="button"
                      className={cn(quietButtonClassName, 'h-8 underline')}
                      onClick={() => void reload()}
                    >
                      Retry loading tags
                    </button>
                  )}
                </Section>
              )}

              <Section title="Uploaded">
                {DATE_PRESETS.map((choice) => (
                  <Choice
                    key={choice.id}
                    pressed={preset?.id === choice.id}
                    onClick={() => {
                      setCalendar(false)
                      onNarrow(
                        preset?.id === choice.id
                          ? { dateFrom: null, dateTo: null }
                          : presetRange(choice, now)
                      )
                    }}
                  >
                    {choice.label}
                  </Choice>
                ))}
                {/* The calendar is fetched on first use and shown once it is
                here, so the panel never grows in two steps. */}
                <button
                  type="button"
                  data-flare-control=""
                  aria-expanded={calendar}
                  aria-label={picked && `Choose dates, ${picked}`}
                  onPointerEnter={Calendar.preload}
                  onFocus={Calendar.preload}
                  onClick={() =>
                    calendar
                      ? setCalendar(false)
                      : Calendar.show(() => setCalendar(true))
                  }
                  className={cn(
                    'inline-flex h-8 max-w-full items-center gap-1.5 rounded-lg border px-2.5 text-sm transition-colors focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring motion-reduce:transition-none',
                    picked
                      ? 'border-primary bg-primary/10 font-medium text-foreground'
                      : 'border-border/70 text-muted-foreground hover:bg-accent hover:text-foreground'
                  )}
                >
                  <span className="truncate">{picked ?? 'Choose dates'}</span>
                  <ChevronDown
                    aria-hidden="true"
                    className={cn(
                      'h-3 w-3 shrink-0 transition-transform motion-reduce:transition-none',
                      calendar && 'rotate-180'
                    )}
                  />
                </button>
                {calendar && (
                  <div
                    ref={reveal}
                    className="flex w-full justify-center border-t border-border/50 pt-2"
                  >
                    <Calendar
                      mode="range"
                      defaultMonth={range?.from}
                      selected={range}
                      onSelect={(next) =>
                        onNarrow(
                          {
                            dateFrom: next?.from?.toISOString() ?? null,
                            dateTo: next?.to
                              ? endOfDay(next.to).toISOString()
                              : null,
                          },
                          // A range is one step back, not one for each end.
                          Boolean(range?.from && !range.to)
                        )
                      }
                      numberOfMonths={1}
                    />
                  </div>
                )}
              </Section>
            </div>
            {/* At the end of the panel, not pinned under it: a pinned bar
                reads as the panel's end while there is more to scroll to. */}
            {active && (
              <div className="border-t border-border/70 p-2">
                <button
                  type="button"
                  data-flare-control=""
                  onClick={() => {
                    onNarrow(NO_FILTERS)
                    // The button goes with the filters; the keys stay here.
                    panel.current?.focus()
                  }}
                  className="inline-flex h-8 w-full items-center justify-center rounded-lg text-sm text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
                >
                  Clear filters
                </button>
              </div>
            )}
          </div>
        </div>
      </PopoverContent>
    </Popover>
  )
}
