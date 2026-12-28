import { type RefObject, useId, useLayoutEffect, useRef, useState } from 'react'

import {
  ChevronDown,
  ChevronRight,
  Folder,
  FolderInput,
  FolderPlus,
  Link2,
  MoreHorizontal,
  Pencil,
  Share2,
  Trash2,
  Upload,
} from 'lucide-react'

import {
  type FolderAction,
  FolderDialog,
} from '@/components/folders/folder-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuSeparator,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import type { FolderView } from '@/lib/folders/constants'
import { folderTrail } from '@/lib/folders/navigation'
import { UNFILED, uploadHref } from '@/lib/library/contract'
import { allows } from '@/lib/permissions/actions'
import Link from '@/lib/router/link'
import { cn } from '@/lib/utils'

import { useNewIntent } from '@/hooks/use-new-intent'
import { usePermissions } from '@/hooks/use-permissions'
import { useRememberedExpansion } from '@/hooks/use-remembered-expansion'

/** Opens a folder dialog. `from` opened it, and gets the focus back. */
type OpenAction = (action: FolderAction, from?: HTMLElement | null) => void

/**
 * The folders directly inside the one shown, by name: the top level's for
 * All files. Unfiled has none.
 */
function foldersInside(
  folders: FolderView[],
  value: string | null,
  current: FolderView | undefined
) {
  if (value === UNFILED) return []
  return folders
    .filter((folder) => folder.parentId === (current?.id ?? null))
    .sort((a, b) => a.name.localeCompare(b.name))
}

/**
 * The folder dialog: opening it, and where the library and the focus go
 * when it closes.
 */
function useFolderDialog({
  root,
  value,
  onChange,
}: {
  /** Takes the focus when what opened the dialog has gone. */
  root: RefObject<HTMLDivElement | null>
  value: string | null
  onChange: (id: string | null) => void
}) {
  const [action, setAction] = useState<FolderAction | null>(null)
  // What opened the dialog, for as long as it will still be on the page.
  const opener = useRef<HTMLElement | null>(null)
  const open: OpenAction = (next, from = null) => {
    opener.current = from
    setAction(next)
  }
  /** A folder's card is leaving the list shown, and its menu with it. */
  const forgetCard = () => {
    if (opener.current?.closest('section')) opener.current = null
  }
  const dialog = action && (
    <FolderDialog
      action={action}
      onClose={() => setAction(null)}
      returnFocus={() =>
        opener.current?.isConnected ? opener.current : root.current
      }
      onCreated={(folder) => {
        forgetCard()
        onChange(folder.id)
      }}
      onMoved={forgetCard}
      onDeleted={(folder) => {
        opener.current = null
        if (value === folder.id) onChange(folder.parentId)
      }}
    />
  )
  return { open, dialog }
}

export function FolderBrowser({
  folders,
  value,
  onChange,
  loading,
  error,
  onRetry,
}: {
  folders: FolderView[]
  value: string | null
  onChange: (id: string | null) => void
  loading: boolean
  error: boolean
  onRetry: () => void
}) {
  const { user } = usePermissions()
  const canManage = allows(user, 'manageFolders')
  const canShare = allows(user, 'shareFolders')
  const root = useRef<HTMLDivElement>(null)
  const { open, dialog } = useFolderDialog({ root, value, onChange })
  const [expanded, toggleExpanded] = useRememberedExpansion(
    `flare:folders:${user?.id ?? 'anonymous'}:${value ?? 'all'}`
  )

  const foldersId = useId()
  const current = folders.find((folder) => folder.id === value)
  const children = foldersInside(folders, value, current)
  // New folder waits for the list, which says which folder is shown.
  const createDisabled = loading || error || folderMissing(value, current)
  // `?new=folder`, as search sends it: New folder, in the folder shown.
  useNewIntent(
    'folder',
    () =>
      open(
        { kind: 'create', parentId: current?.id ?? null },
        root.current?.querySelector<HTMLElement>('button[title="New folder"]')
      ),
    canManage && !createDisabled
  )
  return (
    <div
      ref={root}
      // Takes the focus when a dialog closes and what opened it has gone.
      tabIndex={-1}
      className="mt-4 border-t border-border/50 pt-4 outline-none"
    >
      <div className="flex flex-wrap items-center justify-between gap-x-1 gap-y-3 sm:gap-3">
        {folders.length || value ? (
          <LibraryNav
            value={value}
            onChange={onChange}
            folderCount={children.length}
            inFolder={!!current}
            expanded={expanded}
            foldersId={foldersId}
            onToggle={toggleExpanded}
          />
        ) : (
          <NoFolders loading={loading} error={error} />
        )}
        <FolderToolbar
          current={current}
          canManage={canManage}
          canShare={canShare}
          // Beside the three library buttons a phone has room for the icon.
          compactCreate={children.length > 0 && !current}
          createDisabled={createDisabled}
          onAction={open}
        />
        {current && !loading && !error && (
          <FolderTrail
            trail={folderTrail(folders, current.id)}
            currentId={current.id}
            canUpload={allows(user, ['uploadFiles', 'fileIntoFolder'])}
            onChange={onChange}
          />
        )}
      </div>
      <FolderStatus
        error={error}
        loading={loading}
        value={value}
        missing={folderMissing(value, current)}
        onRetry={onRetry}
        onChange={onChange}
      >
        {children.length > 0 && (
          <SubfolderGrid
            id={foldersId}
            label={current ? 'Subfolders' : 'Folders'}
            expanded={expanded}
            folders={folders}
            subfolders={children}
            canManage={canManage}
            canShare={canShare}
            onAction={open}
            onChange={onChange}
          />
        )}
      </FolderStatus>
      {dialog}
    </div>
  )
}

function FolderToolbar({
  current,
  canManage,
  canShare,
  compactCreate,
  createDisabled,
  onAction,
}: {
  current: FolderView | undefined
  canManage: boolean
  canShare: boolean
  compactCreate: boolean
  createDisabled: boolean
  onAction: OpenAction
}) {
  return (
    <div className="flex items-center gap-1">
      {current && canShare && (
        <Button
          variant="ghost"
          size="sm"
          className="max-sm:-ml-1 max-sm:gap-1 max-sm:px-1"
          onClick={(event) =>
            onAction({ kind: 'share', folder: current }, event.currentTarget)
          }
        >
          <Share2 className="h-4 w-4" />
          Share
        </Button>
      )}
      {canManage && (
        <Button
          variant="outline"
          size="sm"
          className={cn(
            'px-2 sm:px-3',
            current && 'max-sm:gap-1 max-sm:px-1.5'
          )}
          title="New folder"
          disabled={createDisabled}
          onClick={(event) =>
            onAction(
              { kind: 'create', parentId: current?.id ?? null },
              event.currentTarget
            )
          }
        >
          <FolderPlus className="h-4 w-4" />
          <span
            className={cn(
              compactCreate && 'max-sm:sr-only',
              current && 'max-[359px]:sr-only'
            )}
          >
            New folder
          </span>
        </Button>
      )}
      {current && (
        <FolderMenu
          folder={current}
          canManage={canManage}
          canShare={canShare}
          onAction={onAction}
        />
      )}
    </div>
  )
}

function SubfolderGrid({
  id,
  label,
  expanded,
  folders,
  subfolders,
  canManage,
  canShare,
  onAction,
  onChange,
}: {
  id: string
  label: string
  expanded: boolean
  folders: FolderView[]
  subfolders: FolderView[]
  canManage: boolean
  canShare: boolean
  onAction: OpenAction
  onChange: (id: string | null) => void
}) {
  return (
    <section
      id={id}
      aria-label={label}
      hidden={!expanded}
      className={cn(
        'mt-3 -mx-1 -mb-1 max-h-64 gap-2 overflow-y-auto rounded-lg p-1 sm:grid-cols-2 lg:grid-cols-3',
        expanded && 'grid'
      )}
    >
      {subfolders.map((folder) => (
        <SubfolderCard
          key={folder.id}
          folder={folder}
          hasSubfolders={folders.some((child) => child.parentId === folder.id)}
          onOpen={() => onChange(folder.id)}
          menu={
            <FolderMenu
              folder={folder}
              canManage={canManage}
              canShare={canShare}
              onAction={onAction}
            />
          }
        />
      ))}
    </section>
  )
}

/** A folder id in the address that the list no longer has. */
function folderMissing(value: string | null, current: FolderView | undefined) {
  return !!value && value !== UNFILED && !current
}

function LibraryNav({
  value,
  onChange,
  folderCount,
  inFolder,
  expanded,
  foldersId,
  onToggle,
}: {
  value: string | null
  onChange: (id: string | null) => void
  folderCount: number
  inFolder: boolean
  expanded: boolean
  foldersId: string
  onToggle: () => void
}) {
  return (
    <nav
      aria-label="File library"
      className={cn(
        'flex min-w-0 flex-wrap items-center gap-1 max-[359px]:gap-0.5 max-[359px]:[&>button]:px-1',
        inFolder && 'max-sm:basis-full'
      )}
    >
      <LibraryNavButton active={value === null} onClick={() => onChange(null)}>
        All files
      </LibraryNavButton>
      <LibraryNavButton
        active={value === UNFILED}
        onClick={() => onChange(UNFILED)}
      >
        Unfiled
      </LibraryNavButton>
      {folderCount > 0 && (
        <Button
          variant="ghost"
          size="sm"
          aria-expanded={expanded}
          aria-controls={foldersId}
          onClick={onToggle}
          className="gap-1.5 px-2 text-sm text-muted-foreground sm:px-3"
        >
          {/* A phone gives the icon's room to New folder, beside it. */}
          <Folder className="hidden h-4 w-4 sm:block" />
          {inFolder ? 'Subfolders' : 'Folders'}
          <span className="tabular-nums">{folderCount}</span>
          <ChevronDown
            className={cn(
              'h-3.5 w-3.5 transition-transform',
              expanded && 'rotate-180'
            )}
          />
        </Button>
      )}
    </nav>
  )
}

function LibraryNavButton({
  active,
  onClick,
  children,
}: {
  active: boolean
  onClick: () => void
  children: React.ReactNode
}) {
  return (
    <Button
      variant={active ? 'secondary' : 'ghost'}
      size="sm"
      className={cn('px-2 text-sm sm:px-3', !active && 'text-muted-foreground')}
      aria-current={active ? 'page' : undefined}
      onClick={onClick}
    >
      {children}
    </Button>
  )
}

/** Holds the toolbar's place while folders load or fail; otherwise says there are none. */
function NoFolders({ loading, error }: { loading: boolean; error: boolean }) {
  if (loading || error) return <span aria-hidden="true" />
  return <p className="text-sm text-muted-foreground">No folders yet</p>
}

function FolderMenu({
  folder,
  canManage,
  canShare,
  onAction,
}: {
  folder: FolderView
  canManage: boolean
  canShare: boolean
  onAction: OpenAction
}) {
  const trigger = useRef<HTMLButtonElement>(null)
  if (!canManage && !canShare) return null
  // The menu's items go as it closes; its button is what a dialog returns to.
  const start = (action: FolderAction) => onAction(action, trigger.current)
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
          ref={trigger}
          variant="ghost"
          size="icon"
          className="h-8 w-8 shrink-0 data-[state=open]:bg-accent"
          aria-label={`Manage folder ${folder.name}`}
        >
          <MoreHorizontal className="h-4 w-4" />
        </Button>
      </DropdownMenuTrigger>
      {/* Sized like the file card's menu. */}
      <DropdownMenuContent align="end" className="w-56">
        {canManage && (
          <DropdownMenuItem onSelect={() => start({ kind: 'rename', folder })}>
            <Pencil />
            Rename folder
          </DropdownMenuItem>
        )}
        {canManage && (
          <DropdownMenuItem onSelect={() => start({ kind: 'move', folder })}>
            <FolderInput />
            Move to…
          </DropdownMenuItem>
        )}
        {canShare && (
          <DropdownMenuItem onSelect={() => start({ kind: 'share', folder })}>
            <Share2 />
            Share folder
          </DropdownMenuItem>
        )}
        {canManage && (
          <DropdownMenuItem
            onSelect={() => start({ kind: 'create', parentId: folder.id })}
          >
            <FolderPlus />
            New subfolder
          </DropdownMenuItem>
        )}
        {canManage && (
          <>
            <DropdownMenuSeparator />
            <DropdownMenuItem
              className="text-destructive focus:bg-danger/10 focus:text-destructive"
              onSelect={() => start({ kind: 'delete', folder })}
            >
              <Trash2 />
              Remove folder
            </DropdownMenuItem>
          </>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

/** Shows the folder contents unless loading failed or the folder is gone. */
function FolderStatus({
  error,
  loading,
  value,
  missing,
  onRetry,
  onChange,
  children,
}: {
  error: boolean
  loading: boolean
  value: string | null
  missing: boolean
  onRetry: () => void
  onChange: (id: string | null) => void
  children: React.ReactNode
}) {
  if (error)
    return (
      <p role="alert" className="mt-3 text-sm text-destructive">
        Couldn’t load folders.{' '}
        <button
          data-flare-control
          type="button"
          className="underline"
          onClick={onRetry}
        >
          Try again
        </button>
      </p>
    )
  if (loading && value)
    return (
      <p className="mt-3 text-sm text-muted-foreground" role="status">
        Loading folders…
      </p>
    )
  if (missing)
    return (
      <p role="alert" className="mt-3 text-sm text-muted-foreground">
        This folder is no longer available.{' '}
        <button
          data-flare-control
          type="button"
          className="underline"
          onClick={() => onChange(null)}
        >
          Go to all files
        </button>
      </p>
    )
  return children
}

function FolderTrail({
  trail,
  currentId,
  canUpload,
  onChange,
}: {
  trail: FolderView[]
  currentId: string
  canUpload: boolean
  onChange: (id: string | null) => void
}) {
  const path = useRef<HTMLOListElement>(null)
  // Keep the current folder in view on entry and after a phone rotates.
  // While navigating by keyboard, keep the focused ancestor in view instead.
  useLayoutEffect(() => {
    const list = path.current
    if (!list) return
    const align = () => {
      // Fit whole levels across the available row, including their separators.
      const levels = Math.max(4, Math.floor(list.clientWidth / 88))
      list.style.setProperty('--level-width', `${100 / levels}%`)
      const focused = list.querySelector('button:focus-visible')
      if (focused)
        focused.scrollIntoView({ block: 'nearest', inline: 'nearest' })
      else list.scrollLeft = list.scrollWidth
    }
    align()
    const observer = new ResizeObserver(align)
    observer.observe(list)
    return () => observer.disconnect()
  }, [currentId])

  return (
    // On a phone, Upload here joins the folder actions and the path gets
    // the whole next line. Each separator keeps its own space beside a tap.
    <div className="contents sm:mt-1 sm:flex sm:min-w-0 sm:basis-full sm:items-center sm:gap-3">
      <nav
        aria-label="Folder breadcrumbs"
        className="min-w-0 flex-1 max-sm:order-last max-sm:basis-full"
      >
        <ol
          ref={path}
          onFocus={(event) => {
            // A partly visible ancestor may not scroll on Tab by itself.
            if (event.target.matches(':focus-visible')) {
              event.target.scrollIntoView({
                block: 'nearest',
                inline: 'nearest',
              })
            }
          }}
          className="-mx-1 flex items-center overflow-x-auto text-sm text-muted-foreground"
        >
          <li className="shrink-0">
            <button
              data-flare-control
              type="button"
              onClick={() => onChange(null)}
              className="rounded px-1 hover:text-foreground focus-visible:-outline-offset-2"
            >
              Folders
            </button>
          </li>
          {trail.map((folder, index) => {
            const last = index === trail.length - 1
            return (
              <li
                key={folder.id}
                className="flex min-w-[max(4.125rem,25%)] items-center gap-1 pl-1 sm:min-w-[var(--level-width,4.5rem)]"
              >
                <ChevronRight className="h-3.5 w-3.5 shrink-0" />
                <button
                  data-flare-control
                  type="button"
                  onClick={() => onChange(folder.id)}
                  aria-current={last ? 'page' : undefined}
                  title={folder.name}
                  className={cn(
                    'max-w-56 truncate rounded px-1 hover:text-foreground focus-visible:-outline-offset-2',
                    last && 'font-medium text-foreground'
                  )}
                >
                  {folder.name}
                </button>
              </li>
            )
          })}
        </ol>
      </nav>
      {canUpload && (
        <Button
          variant="ghost"
          size="sm"
          className="-mr-3 shrink-0 max-sm:-mr-1 max-sm:gap-1 max-sm:px-1"
          asChild
        >
          <Link href={uploadHref(currentId)}>
            <Upload className="h-4 w-4" />
            Upload here
          </Link>
        </Button>
      )}
    </div>
  )
}

function SubfolderCard({
  folder,
  hasSubfolders,
  onOpen,
  menu,
}: {
  folder: FolderView
  hasSubfolders: boolean
  onOpen: () => void
  menu: React.ReactNode
}) {
  return (
    <div className="flex min-w-0 items-center rounded-xl border border-border/60 bg-background/50 p-1 transition-colors hover:bg-muted/50">
      <button
        data-flare-control
        type="button"
        onClick={onOpen}
        className="flex min-w-0 flex-1 items-center gap-2.5 rounded-lg p-2 text-left focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring"
        aria-label={`Open folder ${folder.name}`}
      >
        <span className="rounded-lg bg-primary/10 p-1.5 text-primary">
          <Folder className="h-4 w-4" />
        </span>
        <span className="min-w-0 flex-1">
          <span
            className="block truncate text-sm font-medium"
            title={folder.name}
          >
            {folder.name}
          </span>
          <span className="mt-0.5 flex items-center gap-2 text-xs text-muted-foreground">
            {folder.fileCount.toLocaleString('en-US')}{' '}
            {folder.fileCount === 1 ? 'file' : 'files'}
            {hasSubfolders && ' · Subfolders'}
            {folder.shareToken && (
              <Link2 className="h-3 w-3" aria-label="Link sharing enabled" />
            )}
          </span>
        </span>
      </button>
      {menu}
    </div>
  )
}
