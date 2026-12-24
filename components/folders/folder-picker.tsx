'use client'

import {
  type ReactNode,
  type RefObject,
  useCallback,
  useEffect,
  useRef,
  useState,
} from 'react'

import { Folder, Inbox, Plus, X } from 'lucide-react'

import {
  FolderOption,
  folderListClassName,
} from '@/components/folders/folder-option'
import { PickerFrame } from '@/components/tags/tag-picker'
import { Button } from '@/components/ui/button'
import { Input } from '@/components/ui/input'

import { errorMessage } from '@/lib/client/request'
import {
  FOLDER_NAME_MAX_LENGTH,
  type FolderView,
} from '@/lib/folders/constants'
import { folderPath } from '@/lib/folders/navigation'
import { nameKey, normalizeName } from '@/lib/library/normalize'
import { allows } from '@/lib/permissions/actions'
import { cn } from '@/lib/utils'
import { scrollFadeRef } from '@/lib/utils/scroll-fade'

import { choosableFolders, createFolder, useFolders } from '@/hooks/use-folders'
import { usePermissions } from '@/hooks/use-permissions'
import { useRequestLifetime } from '@/hooks/use-request-lifetime'

/** A list this long scrolls, so it gets a field to find a folder in. */
const SEARCH_FROM = 6

export type FolderPickerProps = {
  /** The chosen folder's id, null for no folder, undefined before a choice. */
  value: string | null | undefined
  /** A folder was chosen or created: its id, or null for no folder. */
  onChange: (folderId: string | null) => void
  /** What the row for no folder says; false leaves the row out. */
  noFolder?: string | false
  /** Folders that can't be chosen, nor anything inside them. */
  exclude?: readonly string[]
  /** New folders go inside the chosen folder rather than at the top level. */
  nest?: boolean
  /** Whether New folder is offered. The role's `folders.manage` by default. */
  canCreate?: boolean
  disabled?: boolean
  /** Names the list for screen readers. */
  label?: string
  /**
   * Names the field a new folder is typed in, for screen readers. For a form
   * with a field of its own called “New folder name”.
   */
  newFolderLabel?: string
  /** Draws the list in its own frame, as it sits in a dialog. */
  framed?: boolean
  /**
   * `naming` while a new folder's name is being typed, `saving` while it is
   * made, `idle` otherwise: for a dialog whose own buttons should wait.
   */
  onCreating?: (state: 'idle' | 'naming' | 'saving') => void
  className?: string
  /** For the scrolling list, such as another maximum height. */
  listClassName?: string
}

type Creating = 'idle' | 'naming' | 'saving'

/** What the picker shows for the folders listed and what is typed. */
function pickerView(
  list: Pick<ReturnType<typeof useFolders>, 'folders' | 'loading' | 'error'>,
  {
    exclude,
    search,
    noFolder,
    nest,
    value,
    mayCreate,
  }: {
    exclude: readonly string[] | undefined
    search: string
    noFolder: string | false
    nest: boolean
    value: string | null | undefined
    /** The role may make folders. */
    mayCreate: boolean
  }
) {
  const { folders } = list
  const choosable = choosableFolders(folders, exclude)
  const searchable = choosable.length >= SEARCH_FROM
  const wanted = searchable ? search.trim().toLowerCase() : ''
  const matching = choosable
    .map((folder) => ({ id: folder.id, path: folderPath(folders, folder.id) }))
    .filter((folder) => folder.path.toLowerCase().includes(wanted))
    .sort((a, b) => a.path.localeCompare(b.path))
  const none =
    noFolder !== false && noFolder.toLowerCase().includes(wanted)
      ? noFolder
      : null
  const state = list.loading
    ? ('loading' as const)
    : list.error
      ? ('failed' as const)
      : ('ready' as const)
  // The folder a new one goes inside, when the caller nests them.
  const parent = nest && typeof value === 'string' ? value : null
  const parentMissing =
    !!parent && state === 'ready' && !folders.some(({ id }) => id === parent)
  const inside = parent && !parentMissing ? folderPath(folders, parent) : null
  const canCreate = mayCreate && state === 'ready'
  // A search that found nothing is most likely the name wanted.
  const unmatched = wanted && !matching.length && !none ? search.trim() : ''
  // Made straight from the search. Inside a folder, the naming row comes
  // first, because it says where the new folder goes.
  const quick =
    canCreate && unmatched && !inside && !parentMissing ? unmatched : null
  return {
    state,
    /**
     * The folder of this name where a new one would go, if it can be chosen.
     * Names compare as they are stored, so this and the server agree.
     */
    named: (name: string) => {
      const key = nameKey(normalizeName(name))
      return choosable.find(
        (folder) => folder.parentId === parent && nameKey(folder.name) === key
      )
    },
    /** The list is long enough for a field to find a folder in. */
    searchable,
    matching,
    /** What the row for no folder says, when it is shown. */
    none,
    /** There are rows, for what is under the list to be set apart from. */
    divided: !!none || matching.length > 0,
    /** New folder is offered: the role may, and the folders are known. */
    canCreate,
    /** The searched name that nothing has, or the empty string. */
    unmatched,
    /** That name, where Create makes it as it is. */
    quick,
    /** A search found nothing, and Create doesn't say as much. */
    noMatches: !!unmatched && !quick,
    parent,
    parentMissing,
    /** The path a new folder goes inside, when not the top level. */
    inside,
  }
}

/** Naming and making a new folder in the picker's list. */
function useNewFolder({
  parent,
  blocked,
  disabled,
  named,
  add,
  changed,
  onCreating,
  onChosen,
}: {
  /** The folder it goes inside, or null for the top level. */
  parent: string | null
  /** The folder it would go inside is gone. */
  blocked: boolean
  disabled: boolean
  /** The folder that already has a name there, if one does. */
  named: (name: string) => FolderView | undefined
  add: (folder: FolderView) => void
  changed: () => Promise<unknown>
  onCreating?: (state: Creating) => void
  /** The folder named was made, or was there already. */
  onChosen: (folderId: string) => void
}) {
  const lifetime = useRequestLifetime()
  const [naming, setNaming] = useState(false)
  const [name, setName] = useState('')
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  // Leaving the name field puts the focus back on New folder.
  const refocus = useRef(false)
  const locked = disabled || busy

  const start = (suggested: string) => {
    setName(suggested)
    setError('')
    setNaming(true)
    onCreating?.('naming')
  }
  const stop = () => {
    refocus.current = true
    setNaming(false)
    setError('')
    onCreating?.('idle')
  }
  const finish = (folderId: string, focus: boolean) => {
    refocus.current = focus
    setNaming(false)
    setName('')
    setError('')
    onCreating?.('idle')
    onChosen(folderId)
  }
  /**
   * Makes the folder being named, or `typed` when the name comes from the
   * search, and chooses it. `focus` moves the focus to New folder after.
   */
  const create = async (typed = name, focus = true) => {
    const { signal } = lifetime.current
    const wanted = typed.trim()
    if (signal.aborted || locked || blocked || !wanted) return
    // A folder of that name is already there: it is the one meant.
    const found = named(wanted)
    if (found) return finish(found.id, focus)
    setBusy(true)
    setError('')
    onCreating?.('saving')
    let folder: FolderView | null = null
    try {
      folder = await createFolder(wanted, parent, signal)
    } catch (failure) {
      if (!signal.aborted)
        setError(
          errorMessage(failure, 'Couldn’t create this folder. Try again.')
        )
    }
    if (signal.aborted) return
    setBusy(false)
    if (!folder) return onCreating?.(naming ? 'naming' : 'idle')
    // Listed from the answer before it is chosen, so its row and name are
    // there to show whether or not the lists load again.
    add(folder)
    void changed()
    finish(folder.id, focus)
  }
  return {
    naming,
    name,
    setName,
    busy,
    locked,
    error,
    refocus,
    start,
    stop,
    create,
  }
}

/**
 * One folder to choose, with New folder in the list: type a name, press
 * Enter, and the folder exists and is chosen. A name that is already a
 * folder there chooses that folder. Sits in a popover, a dialog or a page as
 * it is, and keeps Escape to itself while a name is being typed.
 */
export function FolderPicker({
  value,
  onChange,
  noFolder = 'Unfiled',
  exclude,
  nest = false,
  canCreate: mayCreate,
  disabled = false,
  label = 'Folder',
  newFolderLabel = 'New folder name',
  framed = false,
  onCreating,
  className,
  listClassName,
}: FolderPickerProps) {
  const { user } = usePermissions()
  const list = useFolders()
  const [search, setSearch] = useState('')
  const view = pickerView(list, {
    exclude,
    search,
    noFolder,
    nest,
    value,
    mayCreate: mayCreate ?? allows(user, 'manageFolders'),
  })
  const choose = (folderId: string) => {
    setSearch('')
    onChange(folderId)
  }
  const creating = useNewFolder({
    parent: view.parent,
    blocked: view.parentMissing,
    disabled,
    named: view.named,
    add: list.add,
    changed: list.changed,
    onCreating,
    onChosen: choose,
  })

  /** Enter in the search: the folder of that name, made if nothing matches. */
  const submitSearch = () => {
    const typed = search.trim()
    if (!typed || creating.locked) return
    const found = view.named(typed)
    if (found) return choose(found.id)
    if (view.quick) return void creating.create(view.quick, false)
    if (view.canCreate && view.unmatched && view.inside)
      creating.start(view.unmatched)
  }

  return (
    <PickerFrame
      className={cn('space-y-2', className)}
      // Escape first takes back the name being typed, then the search.
      onEscape={
        creating.naming
          ? () => {
              if (!creating.busy) creating.stop()
            }
          : search
            ? () => setSearch('')
            : null
      }
    >
      {view.searchable && (
        <Input
          aria-label="Find a folder"
          placeholder="Find a folder…"
          value={search}
          onChange={(event) => setSearch(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            // Never the form around the picker.
            event.preventDefault()
            submitSearch()
          }}
          // Read-only rather than disabled while saving, so focus stays here.
          readOnly={creating.busy}
          disabled={disabled}
        />
      )}
      <div className={cn(framed && 'rounded-xl border p-1')}>
        <FolderList
          label={label}
          className={listClassName}
          state={view.state}
          chosen={value}
          busy={creating.busy}
          onRetry={() => void list.reload()}
        >
          <FolderRows
            view={view}
            value={value}
            disabled={creating.locked}
            onChange={onChange}
          />
        </FolderList>
        {/* The list scrolls above; this stays in view under it. */}
        {view.canCreate && (
          <NewFolder
            creating={creating}
            label={newFolderLabel}
            view={view}
            disabled={disabled}
          />
        )}
      </div>
      {creating.error && (
        <p role="alert" className="px-1 text-sm text-destructive">
          {creating.error}
        </p>
      )}
    </PickerFrame>
  )
}

/**
 * Scrolls the list, and nothing around it, to put the chosen row in the
 * middle, clear of the faded edges. A row already in view stays where it is.
 */
function showChosenRow(list: HTMLElement) {
  const row = list.querySelector<HTMLElement>('[aria-pressed="true"]')
  if (!row) return
  const top =
    row.offsetParent === list ? row.offsetTop : row.offsetTop - list.offsetTop
  const hidden =
    top < list.scrollTop ||
    top + row.offsetHeight > list.scrollTop + list.clientHeight
  if (hidden) list.scrollTop = top - (list.clientHeight - row.offsetHeight) / 2
}

/** The scrolling list: its rows once the folders are known, or why not. */
function FolderList({
  label,
  className,
  state,
  chosen,
  busy,
  onRetry,
  children,
}: {
  label: string
  className?: string
  state: 'loading' | 'failed' | 'ready'
  /** The chosen folder, whose row the list keeps in view. */
  chosen: string | null | undefined
  busy: boolean
  onRetry: () => void
  children: ReactNode
}) {
  const list = useRef<HTMLDivElement | null>(null)
  const attach = useCallback((node: HTMLDivElement | null) => {
    list.current = node
    return scrollFadeRef(node)
  }, [])
  // When the list first shows and when the choice changes: a long list opens
  // on where things are now, and a folder just made is seen to be chosen.
  useEffect(() => {
    if (state === 'ready' && list.current) showChosenRow(list.current)
  }, [state, chosen])
  return (
    <div
      ref={attach}
      role="group"
      aria-label={label}
      aria-busy={state === 'loading' || busy}
      className={cn(folderListClassName, 'max-h-[16.5rem]', className)}
    >
      {state === 'loading' && (
        <p className="p-3 text-sm text-muted-foreground">Loading folders…</p>
      )}
      {state === 'failed' && (
        <Button type="button" variant="outline" onClick={onRetry}>
          Retry loading folders
        </Button>
      )}
      {state === 'ready' && children}
    </div>
  )
}

function FolderRows({
  view,
  value,
  disabled,
  onChange,
}: {
  view: ReturnType<typeof pickerView>
  value: string | null | undefined
  disabled: boolean
  onChange: (folderId: string | null) => void
}) {
  return (
    <>
      {view.none && (
        <FolderOption
          icon={<Inbox aria-hidden="true" />}
          label={view.none}
          selected={value === null}
          disabled={disabled}
          onSelect={() => onChange(null)}
        />
      )}
      {view.matching.map((folder) => (
        <FolderOption
          key={folder.id}
          icon={<Folder aria-hidden="true" />}
          label={folder.path}
          selected={value === folder.id}
          disabled={disabled}
          onSelect={() => onChange(folder.id)}
        />
      ))}
      {view.noMatches && (
        <p className="p-3 text-sm text-muted-foreground">
          No matching folders.
        </p>
      )}
    </>
  )
}

const underListClassName =
  'flex w-full items-center gap-3 rounded-lg px-3 py-2.5 text-left text-sm hover:bg-accent hover:text-accent-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring disabled:pointer-events-none disabled:opacity-50 [@media(pointer:coarse)]:min-h-11'

/**
 * Under the list: New folder, the row that names one, or Create for a
 * searched name that no folder has.
 */
function NewFolder({
  creating,
  label,
  view,
  disabled,
}: {
  creating: ReturnType<typeof useNewFolder>
  /** Names the name field for screen readers. */
  label: string
  view: ReturnType<typeof pickerView>
  disabled: boolean
}) {
  const { refocus } = creating
  const { quick, inside, parentMissing: blocked } = view
  return (
    <div className={cn(view.divided && 'mt-1 border-t border-border/60 pt-1')}>
      {creating.naming ? (
        <NewFolderRow
          label={label}
          name={creating.name}
          onNameChange={creating.setName}
          inside={inside}
          busy={creating.busy}
          blocked={blocked}
          onSubmit={() => void creating.create()}
          onCancel={creating.stop}
        />
      ) : quick ? (
        <button
          type="button"
          // Not disabled while it saves, which would drop the focus.
          disabled={disabled}
          onClick={() => void creating.create(quick)}
          className={underListClassName}
        >
          <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
          <span className="min-w-0 break-words">Create “{quick}”</span>
        </button>
      ) : (
        <NewFolderButton
          refocusRef={refocus}
          disabled={creating.locked || blocked}
          // A search that found nothing is the name to start from.
          onClick={() => creating.start(view.unmatched)}
        />
      )}
    </div>
  )
}

function NewFolderButton({
  refocusRef,
  disabled,
  onClick,
}: {
  /** Set when the name field just closed: the button takes the focus. */
  refocusRef: RefObject<boolean>
  disabled: boolean
  onClick: () => void
}) {
  return (
    <button
      type="button"
      ref={(node) => {
        if (!node || !refocusRef.current) return
        refocusRef.current = false
        node.focus()
      }}
      disabled={disabled}
      onClick={onClick}
      className={underListClassName}
    >
      <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
      New folder
    </button>
  )
}

/** New folder, being named in the list: Enter makes it. */
function NewFolderRow({
  label,
  name,
  onNameChange,
  inside,
  busy,
  blocked,
  onSubmit,
  onCancel,
}: {
  label: string
  name: string
  onNameChange: (name: string) => void
  /** The path of the folder it goes inside, when not the top level. */
  inside: string | null
  busy: boolean
  blocked: boolean
  onSubmit: () => void
  onCancel: () => void
}) {
  return (
    // Escape leaves the naming: the picker's frame sees to it.
    <div className="space-y-1.5 p-1" data-naming-folder="">
      <div className="flex items-center gap-1.5">
        <Input
          autoFocus
          aria-label={label}
          placeholder="Folder name"
          enterKeyHint="done"
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          onKeyDown={(event) => {
            if (event.key !== 'Enter' || event.nativeEvent.isComposing) return
            // Never the form around the picker: Enter makes the folder.
            event.preventDefault()
            onSubmit()
          }}
          maxLength={FOLDER_NAME_MAX_LENGTH}
          readOnly={busy}
          className="min-w-0 flex-1"
        />
        <Button
          type="button"
          size="sm"
          className="h-9 shrink-0"
          disabled={busy || blocked || !name.trim()}
          onClick={onSubmit}
        >
          Create
        </Button>
        <Button
          type="button"
          size="icon"
          variant="ghost"
          className="h-9 w-9 shrink-0"
          aria-label="Cancel new folder"
          disabled={busy}
          onClick={onCancel}
        >
          <X className="h-4 w-4" aria-hidden="true" />
        </Button>
      </div>
      {inside && (
        <p className="break-words px-2 text-xs text-muted-foreground">
          Inside {inside}
        </p>
      )}
    </div>
  )
}
