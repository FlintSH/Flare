import { useEffect, useEffectEvent, useId, useRef, useState } from 'react'

import { Loader2, Search } from 'lucide-react'

import { Dialog, DialogContent, DialogTitle } from '@/components/ui/dialog'

import { pasteIsWhole } from '@/lib/client/give'
import type { InstanceFeatures } from '@/lib/navigation/places'

import { usePermissions } from '@/hooks/use-permissions'

import { optionId, useChoice } from './find-choice'
import { FindList } from './find-list'
import { forgetLastFind, ownKeys, peekLastFind } from './find-memory'
import { useFind } from './use-find'

/**
 * What has focus, or, inside a panel that closes when search opens over it
 * (the library's Filter panel), the button that opened the panel.
 */
function focusedOrItsButton() {
  const focused = document.activeElement as HTMLElement | null
  const panel = focused?.closest(
    '[data-radix-popper-content-wrapper]'
  )?.firstElementChild
  return (
    (panel?.id &&
      document.querySelector<HTMLElement>(
        `[aria-controls="${CSS.escape(panel.id)}"]`
      )) ||
    focused
  )
}

/**
 * Search over any page, opened with ⌘K or from the account menu. A card over
 * the page on wide screens, the whole screen on a phone. Typed words are
 * searched once they could mean something; pasted secrets, links and long text
 * never are.
 */
export function FindPalette({
  onClose,
  features,
  onManageTags,
}: {
  /** `false` when it closes because you went somewhere: focus stays there. */
  onClose: (restoreFocus?: boolean) => void
  features: InstanceFeatures
  /** Opens the tag manager, which the host holds: its list, or a new tag. */
  onManageTags: (start?: 'new') => void
}) {
  const { user } = usePermissions()
  // What had focus when search opened (the account menu's button, the
  // library's field): closing hands it back, unless a row took you elsewhere.
  const [opener] = useState(focusedOrItsButton)
  const returning = useRef(true)
  const close = (restoreFocus = true) => {
    returning.current = restoreFocus
    onClose(restoreFocus)
  }
  // Opened again after showing a result, it comes back to that search with
  // the result chosen, so the next match is a key away. Once.
  const [opened] = useState(() => {
    const resumed = peekLastFind(user?.id)
    return { query: resumed?.query ?? '', row: resumed?.row }
  })
  // Not in the initializer, which React may run twice.
  useEffect(forgetLastFind, [])
  const [query, setQuery] = useState(opened.query)
  // Enter pressed while the words were still being searched: it runs the
  // first row of their answer, not of the one before.
  const enterWaiting = useRef(false)
  const input = useRef<HTMLInputElement>(null)
  const selectedOnFocus = useRef(false)
  const listId = useId()

  const find = useFind({
    query,
    place: 'overlay',
    features,
    close,
    leaving: () => {},
    onManageTags,
  })
  const choice = useChoice(find, true, opened.row)
  const { active } = choice
  const runActive = useEffectEvent(() => void active?.run())
  useEffect(() => {
    if (!enterWaiting.current || find.searching) return
    enterWaiting.current = false
    // Only an answer runs it: a failed search leaves the Enter unanswered
    // rather than guessing, and words cleared meanwhile cancel it.
    if (find.answered) runActive()
  }, [find.searching, find.answered])

  const type = (next: string) => {
    setQuery(next)
    // New words: an Enter waiting on the old ones, and a row picked among
    // them, no longer apply.
    enterWaiting.current = false
    choice.reset()
  }

  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) close()
      }}
    >
      <DialogContent
        showCloseButton={false}
        aria-describedby={undefined}
        data-flare-fullscreen=""
        // Esc is its own: it clears the words first, then closes.
        onEscapeKeyDown={(event) => event.preventDefault()}
        // The field takes focus as it opens, not the dialog's first control.
        onOpenAutoFocus={(event) => {
          event.preventDefault()
          input.current?.focus()
        }}
        onCloseAutoFocus={(event) => {
          event.preventDefault()
          if (returning.current && opener?.isConnected)
            opener.focus({ preventScroll: true })
        }}
        className="gap-0 overflow-hidden p-0 max-sm:!m-0 max-sm:h-[100dvh] max-sm:max-h-[100dvh] max-sm:w-full max-sm:max-w-none max-sm:rounded-none sm:mb-auto sm:mt-[12vh] sm:max-w-[40rem] sm:p-0"
      >
        <div
          className="flex h-full flex-col"
          onKeyDown={(event) => {
            // Keys that end an IME composition aren't a choice.
            if (event.nativeEvent.isComposing) return
            if (event.key === 'Escape') {
              event.preventDefault()
              enterWaiting.current = false
              // Esc undoes what was typed first, then closes.
              if (query !== opened.query && query) type(opened.query)
              else close()
              return
            }
            if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
              event.preventDefault()
              // A row chosen now is what Enter means, not the answer awaited.
              enterWaiting.current = false
              choice.move(event.key === 'ArrowDown' ? 1 : -1)
              return
            }
            if (event.key !== 'Enter') return
            event.preventDefault()
            // ⌘/Ctrl+Enter only ever copies: a row with nothing to copy
            // isn't run instead.
            if (event.metaKey || event.ctrlKey) {
              if (active?.copy) void find.copy(active.copy)
              return
            }
            if (find.busy) return
            if (!find.reason && !choice.picked && find.searching) {
              enterWaiting.current = true
              return
            }
            void active?.run()
          }}
        >
          <DialogTitle className="sr-only">Search</DialogTitle>
          <div className="flex items-center gap-2 border-b border-border/70 px-4">
            <Search className="h-4 w-4 shrink-0 text-primary" />
            <input
              ref={input}
              role="combobox"
              aria-label="Search"
              aria-expanded
              aria-controls={listId}
              aria-autocomplete="list"
              aria-activedescendant={optionId(listId, find, active?.value)}
              autoComplete="off"
              autoCorrect="off"
              spellCheck={false}
              // The dialog focuses the field after it opens; the first
              // focus selects what it opened with, so typing starts a new
              // search and → refines it.
              onFocus={(event) => {
                if (selectedOnFocus.current) return
                selectedOnFocus.current = true
                event.currentTarget.select()
              }}
              value={query}
              onChange={(event) => type(event.target.value)}
              onPaste={(event) => {
                // An input keeps one line of what's pasted; search keeps
                // the whole text so it can offer Paste instead.
                const pasted = event.clipboardData.getData('text/plain')
                if (!pasteIsWhole(pasted)) return
                event.preventDefault()
                type(pasted)
              }}
              placeholder="Search files, links and more"
              className="h-12 min-w-0 flex-1 bg-transparent text-base outline-none placeholder:text-muted-foreground sm:h-14"
            />
            {find.busy && (
              <Loader2
                className="h-4 w-4 animate-spin text-muted-foreground"
                aria-label="Working"
              />
            )}
            <kbd className="hidden rounded border border-border/70 px-1.5 font-sans text-xs text-muted-foreground sm:block">
              Esc
            </kbd>
            <button
              data-flare-control
              type="button"
              className="-mr-1 px-1 text-sm text-muted-foreground sm:hidden"
              onClick={() => close()}
              onKeyDown={ownKeys}
            >
              Close
            </button>
          </div>
          <FindList
            find={find}
            id={listId}
            active={active?.value}
            onPick={(value) => {
              enterWaiting.current = false
              choice.pick(value)
            }}
            className="min-h-0 flex-1 sm:max-h-[min(28rem,60vh)]"
          />
          <p className="sr-only" role="status" aria-live="polite">
            {find.announcement}
          </p>
        </div>
      </DialogContent>
    </Dialog>
  )
}
