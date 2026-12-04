import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useId,
  useRef,
  useState,
} from 'react'

import { Search, X } from 'lucide-react'

import { useFindHost } from '@/components/find/find-host'
import type {
  SuggestionControls,
  SuggestionState,
} from '@/components/find/library-suggestions'
import { onDemand } from '@/components/shared/on-demand'

import { asLink, linkCarriesCredential, searchHold } from '@/lib/client/give'
import type { LibraryFilters } from '@/lib/library/contract'
import type { FilterToken, Narrowing } from '@/lib/library/narrowing'
import { cn } from '@/lib/utils'

const LibrarySuggestions = onDemand(() =>
  import('@/components/find/library-suggestions').then(
    (module) => module.LibrarySuggestions
  )
)

/** How long typing rests before the words become the library's search. */
const APPLY_MS = 250

const tokenClassName =
  'group inline-flex h-7 min-w-0 max-w-full items-center gap-1 rounded-md border border-border/70 bg-muted pl-2 pr-1.5 text-xs font-medium transition-colors hover:border-border hover:bg-accent focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring'

/**
 * The library's search field, and everything that narrows the library: the
 * words you type filter the grid as you type them, and each filter sits in
 * the field as a token that comes out on its own. Below it, what the words
 * could mean in the library besides a file name: a filter or a folder.
 */
export function SearchField({
  filters,
  tokens,
  onSearch,
  onNarrow,
  onListed,
  children,
  placeholder = 'Search your files',
  boxRef,
  inputRef,
}: {
  filters: LibraryFilters
  /** The filters in effect, as the field shows them. */
  tokens: readonly FilterToken[]
  /** The words, as they're typed. */
  onSearch: (words: string) => void
  /** Any other change to what the library shows. */
  onNarrow: (changes: Narrowing) => void
  /** Whether the list under the field is showing. */
  onListed?: (listed: boolean) => void
  /** The Filter button, at the field's end. */
  children: ReactNode
  /**
   * What the field searches, the open folder or everything: its name, and
   * what it says while it's empty.
   */
  placeholder?: string
  /** The field's box, which the Filter panel opens under. */
  boxRef?: RefObject<HTMLDivElement | null>
  /** The input, for focus that comes back to the field. */
  inputRef?: RefObject<HTMLInputElement | null>
}) {
  const { features, manageTags } = useFindHost()
  const [text, setText] = useState(filters.search)
  // The same words, as soon as they change. A row can put other words in the
  // field and take the focus away in one go; what the field then holds is
  // these, not the words it last drew.
  const now = useRef(text)
  const write = useCallback((words: string) => {
    now.current = words
    setText(words)
  }, [])
  const [focused, setFocused] = useState(false)
  // The list waits for words typed in this visit to the field, and stays
  // away once Enter or Esc put it away, until the words change.
  const [suggesting, setSuggesting] = useState(false)
  const [list, setList] = useState<SuggestionState>({ expanded: false })
  const ownInput = useRef<HTMLInputElement>(null)
  const input = inputRef ?? ownInput
  const controls = useRef<SuggestionControls | null>(null)
  const trailing = useRef<HTMLDivElement>(null)
  const clear = useRef<HTMLButtonElement>(null)
  const listId = useId()
  // The words this field last made the library's search, and the search the
  // library had when the field took focus (what Esc goes back to).
  const applied = useRef(filters.search)
  const starting = useRef(filters.search)
  const pending = useRef<ReturnType<typeof setTimeout> | undefined>(undefined)
  // What's typed is a secret, a link or long text: never a search.
  const held = useRef(false)

  // A search that changed somewhere else (Back, a reset, the overlay) shows
  // in the field; its own words coming back from the address don't retype it.
  useEffect(() => {
    if (filters.search === applied.current) return
    applied.current = filters.search
    starting.current = filters.search
    clearTimeout(pending.current)
    pending.current = undefined
    held.current = false
    write(filters.search)
    setSuggesting(false)
  }, [filters.search, write])
  useEffect(() => () => clearTimeout(pending.current), [])

  const apply = useCallback(
    (words: string) => {
      clearTimeout(pending.current)
      pending.current = undefined
      if (words === applied.current) return
      applied.current = words
      onSearch(words)
    },
    [onSearch]
  )
  const type = (next: string) => {
    write(next)
    setSuggesting(true)
    clearTimeout(pending.current)
    pending.current = undefined
    // A link, a secret or long text is for an action, not a search: it never
    // reaches the library's address, which keeps the search it had.
    const { reason } = searchHold(next)
    held.current = Boolean(reason && reason !== 'short')
    if (held.current) return apply(starting.current)
    pending.current = setTimeout(() => apply(next.trim()), APPLY_MS)
  }
  /** The words in the field are the search now, not after the pause. */
  const flush = () => {
    if (!held.current) apply(now.current.trim())
  }
  /** The field shows the library's search again. */
  const show = (words: string) => {
    held.current = false
    write(words)
    setSuggesting(false)
  }
  /** The library goes back to the search it had before these words. */
  const putBack = () => {
    show(starting.current)
    apply(starting.current)
  }
  /** The field's words give way to a change it was offered. */
  const replace = (changes: Narrowing) => {
    const words = changes.search ?? ''
    show(words)
    clearTimeout(pending.current)
    pending.current = undefined
    applied.current = words
    starting.current = words
    onNarrow({ ...changes, search: words })
  }

  const showList = focused && suggesting && Boolean(text.trim())
  const listed = showList && list.expanded
  useEffect(() => onListed?.(listed), [onListed, listed])
  // A phone's field has room for the words or for one token, not for both
  // and not for several: the Filter button counts the filters there instead
  // (it reads `data-crowded`), and its panel shows which they are. A token
  // too long to show whole is counted too, not cut short.
  const [cut, setCut] = useState<string>()
  const whole = useCallback((label: HTMLSpanElement | null) => {
    if (!label || typeof ResizeObserver === 'undefined') return
    const sizes = new ResizeObserver(() => {
      // A hidden token has no width to go by: what it was stands.
      if (!label.offsetParent) return
      // The words' own width, to a fraction of a pixel: an ellipsis takes
      // less than a whole one.
      const words = document.createRange()
      words.selectNodeContents(label)
      if (
        words.getBoundingClientRect().width -
          label.getBoundingClientRect().width >
        0.02
      )
        setCut(label.textContent ?? undefined)
    })
    sizes.observe(label)
    return () => sizes.disconnect()
  }, [])
  // A window that changed width may have the room now: once it settles the
  // token shows and is measured again. A keyboard or an address bar changes
  // the height alone, and nothing about the fit.
  useEffect(() => {
    if (!cut) return
    const width = window.innerWidth
    let settled: ReturnType<typeof setTimeout>
    const again = () => {
      clearTimeout(settled)
      if (window.innerWidth !== width)
        settled = setTimeout(() => setCut(undefined), 150)
    }
    window.addEventListener('resize', again)
    return () => {
      clearTimeout(settled)
      window.removeEventListener('resize', again)
    }
  }, [cut])
  const several = tokens.length > 1
  const crowded =
    tokens.length > 0 && (several || Boolean(text) || cut === tokens[0].label)

  return (
    <div className="relative min-w-0 flex-1 sm:max-w-[32rem]">
      <div
        ref={boxRef}
        data-crowded={crowded ? '' : undefined}
        // A click on the field's own surface is a click on its input.
        onMouseDown={(event) => {
          if (event.target !== event.currentTarget) return
          event.preventDefault()
          input.current?.focus()
        }}
        className={cn(
          'group/field flex min-h-11 cursor-text items-start gap-1 rounded-xl border border-control bg-background/70 py-[3px] pl-3.5 pr-1 shadow-sm transition-[border-color,box-shadow] motion-reduce:transition-none',
          focused && 'border-ring ring-2 ring-ring/25'
        )}
      >
        <Search
          aria-hidden="true"
          className={cn(
            'pointer-events-none mt-[9px] h-4 w-4 shrink-0 text-muted-foreground',
            (focused || text) && 'text-primary'
          )}
        />
        <div
          onMouseDown={(event) => {
            if (event.target !== event.currentTarget) return
            event.preventDefault()
            input.current?.focus()
          }}
          className="flex min-w-0 flex-1 items-center gap-1.5 pl-1.5 sm:flex-wrap"
        >
          {tokens.map((token) => (
            <button
              key={token.id}
              type="button"
              onClick={() => {
                onNarrow(token.without)
                // The token is gone: the keys go on in the field. A touch
                // screen keeps its keyboard down, and focus goes to the
                // Filter button, which says how many filters are left.
                if (!window.matchMedia('(pointer: coarse)').matches)
                  return input.current?.focus()
                trailing.current
                  ?.querySelector<HTMLElement>(':scope > button:last-of-type')
                  ?.focus({ preventScroll: true })
              }}
              aria-label={`Remove ${token.label} filter`}
              title={token.label}
              className={cn(
                tokenClassName,
                // A phone's one token keeps its width up to the room the
                // field has, less the least the input needs.
                'max-sm:max-w-[calc(100%-2.375rem)] max-sm:shrink-0 group-data-[crowded]/field:max-sm:hidden'
              )}
            >
              <span ref={whole} className="truncate">
                {token.label}
              </span>
              <X
                className="h-3 w-3 shrink-0 text-muted-foreground group-hover:text-foreground"
                aria-hidden="true"
              />
            </button>
          ))}
          <input
            ref={input}
            role="combobox"
            aria-label={placeholder}
            aria-expanded={listed}
            aria-controls={listed ? listId : undefined}
            aria-autocomplete="list"
            aria-activedescendant={listed ? list.active : undefined}
            autoComplete="off"
            autoCorrect="off"
            spellCheck={false}
            enterKeyHint="search"
            // Tokens say what the field holds; the words go after them.
            placeholder={tokens.length ? 'Search' : placeholder}
            value={text}
            onChange={(event) => type(event.target.value)}
            onFocus={() => {
              setFocused(true)
              setSuggesting(false)
              starting.current = applied.current
              LibrarySuggestions.preload()
            }}
            onBlur={(event) => {
              setFocused(false)
              // Words stay as the search. What was never one (a link, a
              // secret) leaves the field with the search the library has.
              if (!held.current) return flush()
              show(applied.current)
              // The clear button leaves with it when that search is empty:
              // Tab on its way there lands on the control after it.
              if (!applied.current && event.relatedTarget === clear.current)
                setTimeout(() =>
                  trailing.current
                    ?.querySelector<HTMLElement>('button')
                    ?.focus()
                )
            }}
            onPaste={(event) => {
              // An input keeps one line of what's pasted; the field keeps
              // the whole text, so it can offer Paste instead of a search.
              const pasted = event.clipboardData.getData('text/plain')
              // A pasted secret (or credential link) replaces what's there,
              // so it's judged, and held back, on its own.
              const alone = searchHold(pasted).reason
              const credentialLink =
                alone === 'link' &&
                Boolean(linkCarriesCredential(asLink(pasted.trim()) ?? ''))
              if (
                !/\n/.test(pasted.trim()) &&
                alone !== 'secret' &&
                !credentialLink
              )
                return
              event.preventDefault()
              type(pasted)
            }}
            onKeyDown={(event) => {
              // Keys that end an IME composition aren't the field's.
              if (event.nativeEvent.isComposing) return
              if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
                if (
                  showList &&
                  controls.current?.move(event.key === 'ArrowDown' ? 1 : -1)
                )
                  event.preventDefault()
                return
              }
              if (event.key === 'Enter') {
                event.preventDefault()
                if (showList && (event.metaKey || event.ctrlKey))
                  return controls.current?.copy()
                // The row the keys are on runs; otherwise the words are the
                // search, and the list is put away.
                if (showList && controls.current?.run()) return
                flush()
                // Kept: Esc now leaves the field instead of undoing them.
                starting.current = applied.current
                setSuggesting(false)
                return
              }
              if (event.key === 'Escape') {
                // Esc puts the list away and keeps the words; then it undoes
                // what was typed; then it leaves the field.
                event.preventDefault()
                if (listed) setSuggesting(false)
                else if (text !== starting.current) putBack()
                else input.current?.blur()
                return
              }
              // In an empty field, Backspace takes the last filter out: one
              // that shows, not one a phone keeps behind the count.
              if (
                event.key === 'Backspace' &&
                tokens.length &&
                !text &&
                !(crowded && window.matchMedia('(max-width: 639px)').matches)
              ) {
                event.preventDefault()
                onNarrow(tokens[tokens.length - 1].without)
              }
            }}
            // Beside a phone's token the input gives up its room first,
            // down to a caret's worth: no placeholder there to cut short.
            className={cn(
              'h-9 min-w-8 flex-[1_1_5rem] bg-transparent text-base outline-none placeholder:text-muted-foreground md:text-sm',
              tokens.length > 0 &&
                !crowded &&
                'max-sm:placeholder:text-transparent'
            )}
          />
        </div>
        <div ref={trailing} className="flex h-9 shrink-0 items-center gap-1">
          {text && (
            <button
              ref={clear}
              type="button"
              onClick={() => {
                // The words go; the filters have their own way out.
                clearTimeout(pending.current)
                pending.current = undefined
                if (applied.current) replace({ search: '' })
                else show('')
                input.current?.focus()
              }}
              aria-label="Clear search"
              title="Clear search"
              className="inline-flex h-8 w-8 items-center justify-center rounded-lg text-muted-foreground transition-colors hover:bg-accent hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
            >
              <X className="h-4 w-4" aria-hidden="true" />
            </button>
          )}
          <span aria-hidden="true" className="h-5 w-px bg-border" />
          {children}
        </div>
      </div>
      {showList && (
        <LibrarySuggestions
          query={text}
          filters={filters}
          listId={listId}
          controlsRef={controls}
          onState={setList}
          features={features}
          onManageTags={manageTags}
          close={(restoreFocus) => {
            setSuggesting(false)
            // A row that went somewhere took the keys with it. One that
            // didn't leaves them in the field, except on a touch screen,
            // where that would keep the keyboard up.
            if (
              restoreFocus === false ||
              window.matchMedia('(pointer: coarse)').matches
            )
              input.current?.blur()
          }}
          leaving={putBack}
          // Words that became a filter come out of the field; words taken to
          // every file stay in it.
          narrow={replace}
        />
      )}
    </div>
  )
}
