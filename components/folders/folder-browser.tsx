'use client'

import { useId, useState, useSyncExternalStore } from 'react'

import Link from 'next/link'

import {
  ChevronDown,
  ChevronRight,
  Folder,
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

import { folderTrail } from '@/lib/folders/navigation'
import type { FolderView } from '@/lib/folders/schema'
import { UNFILED, uploadHref } from '@/lib/library/contract'
import { allows } from '@/lib/permissions/actions'
import { cn } from '@/lib/utils'

import { usePermissions } from '@/hooks/use-permissions'

// Whether the folder list is open, remembered per user and folder. Storage is
// a convenience: a private window or blocked storage keeps it in memory.
const expansionWatchers = new Set<() => void>()
const expansionMemory = new Map<string, boolean>()

function readExpanded(key: string) {
  try {
    return localStorage.getItem(key) === 'open'
  } catch {
    return expansionMemory.get(key) ?? false
  }
}

function writeExpanded(key: string, open: boolean) {
  try {
    localStorage.setItem(key, open ? 'open' : 'closed')
  } catch {
    /* Storage can be disabled. The control still works. */
    expansionMemory.set(key, open)
  }
  expansionWatchers.forEach((watch) => watch())
}

function watchExpanded(watch: () => void) {
  expansionWatchers.add(watch)
  return () => {
    expansionWatchers.delete(watch)
  }
}

function useFolderExpansion(key: string) {
  const expanded = useSyncExternalStore(
    watchExpanded,
    () => readExpanded(key),
    () => false
  )
  return [expanded, () => writeExpanded(key, !expanded)] as const
}

type OpenAction = (action: FolderAction) => void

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
  // With Folder sharing turned off, only a folder that already has a link
  // offers Share, so its owner can still turn the link off.
  const sharingOn = allows(user, 'shareFolders')
  const mayShare = allows(user && { ...user, switchedOff: [] }, 'shareFolders')
  const canShare = (folder?: FolderView | null) =>
    sharingOn || (mayShare && Boolean(folder?.shareToken))
  const [action, setAction] = useState<FolderAction | null>(null)
  const [expanded, toggleExpanded] = useFolderExpansion(
    `flare:folders:${user?.id ?? 'anonymous'}:${value ?? 'all'}`
  )

  const foldersId = useId()
  const current = folders.find((folder) => folder.id === value)
  const children = folders
    .filter((folder) => folder.parentId === (current?.id ?? null))
    .sort((a, b) => a.name.localeCompare(b.name))
  const hasChildren = value !== UNFILED && children.length > 0
  return (
    <div className="mt-4 border-t border-border/50 pt-4">
      <div className="flex flex-wrap items-center justify-between gap-3">
        {folders.length || value ? (
          <LibraryNav
            value={value}
            onChange={onChange}
            folderCount={hasChildren ? children.length : 0}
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
          canShare={canShare(current)}
          compactCreate={hasChildren}
          createDisabled={loading || error || folderMissing(value, current)}
          onAction={setAction}
        />
      </div>
      <FolderStatus
        error={error}
        loading={loading}
        value={value}
        missing={folderMissing(value, current)}
        onRetry={onRetry}
        onChange={onChange}
      >
        {current && (
          <FolderTrail
            trail={folderTrail(folders, current.id)}
            currentId={current.id}
            canUpload={allows(user, ['uploadFiles', 'fileIntoFolder'])}
            onChange={onChange}
          />
        )}
        {hasChildren && (
          <SubfolderGrid
            id={foldersId}
            label={current ? 'Subfolders' : 'Folders'}
            expanded={expanded}
            folders={folders}
            subfolders={children}
            parentId={current?.id ?? null}
            canManage={canManage}
            canShare={canShare}
            createDisabled={loading || error}
            onAction={setAction}
            onChange={onChange}
          />
        )}
      </FolderStatus>
      {action && (
        <FolderDialog
          action={action}
          onClose={() => setAction(null)}
          onCreated={(folder) => onChange(folder.id)}
          onDeleted={(folder) => {
            if (value === folder.id) onChange(folder.parentId)
          }}
        />
      )}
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
          className="gap-2"
          onClick={() => onAction({ kind: 'share', folder: current })}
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
            'gap-2 px-2 sm:px-3',
            compactCreate && 'hidden sm:inline-flex'
          )}
          title="New folder"
          disabled={createDisabled}
          onClick={() =>
            onAction({ kind: 'create', parentId: current?.id ?? null })
          }
        >
          <FolderPlus className="h-4 w-4" aria-hidden="true" />
          New folder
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
  parentId,
  canManage,
  canShare,
  createDisabled,
  onAction,
  onChange,
}: {
  id: string
  label: string
  expanded: boolean
  folders: FolderView[]
  subfolders: FolderView[]
  parentId: string | null
  canManage: boolean
  /** Whether this account may open a folder's sharing. */
  canShare: (folder: FolderView) => boolean
  createDisabled: boolean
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
      {canManage && (
        <div className="col-span-full pb-1 sm:hidden">
          <Button
            variant="outline"
            size="sm"
            disabled={createDisabled}
            onClick={() => onAction({ kind: 'create', parentId })}
          >
            <FolderPlus className="h-4 w-4" aria-hidden="true" />
            New folder
          </Button>
        </div>
      )}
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
              canShare={canShare(folder)}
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
      className="flex min-w-0 flex-wrap items-center gap-1"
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
          className="gap-1.5 text-sm text-muted-foreground"
        >
          <Folder className="h-4 w-4" aria-hidden="true" />
          {inFolder ? 'Subfolders' : 'Folders'}
          <span className="tabular-nums">{folderCount}</span>
          <ChevronDown
            aria-hidden="true"
            className={cn(
              'h-3.5 w-3.5 transition-transform motion-reduce:transition-none',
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
      className={cn('text-sm', !active && 'text-muted-foreground')}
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
  if (!canManage && !canShare) return null
  return (
    <DropdownMenu>
      <DropdownMenuTrigger asChild>
        <Button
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
          <DropdownMenuItem
            onSelect={() => onAction({ kind: 'rename', folder })}
          >
            <Pencil />
            Rename folder
          </DropdownMenuItem>
        )}
        {canShare && (
          <DropdownMenuItem
            onSelect={() => onAction({ kind: 'share', folder })}
          >
            <Share2 />
            Share folder
          </DropdownMenuItem>
        )}
        {canManage && (
          <DropdownMenuItem
            onSelect={() => onAction({ kind: 'create', parentId: folder.id })}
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
              onSelect={() => onAction({ kind: 'delete', folder })}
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
  return (
    // One line at every width: long folder names truncate rather than
    // wrap, so a separator never starts a line. The trail's text and
    // the Upload here button's ink sit on the content edges.
    <div className="mt-4 flex items-center justify-between gap-3">
      <nav aria-label="Folder breadcrumbs" className="min-w-0 flex-1">
        <ol className="-ml-1 flex min-w-0 items-center gap-1 text-sm text-muted-foreground">
          <li className="shrink-0">
            <button
              data-flare-control
              type="button"
              onClick={() => onChange(null)}
              className="rounded px-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background"
            >
              Folders
            </button>
          </li>
          {trail.map((folder, index) => {
            const last = index === trail.length - 1
            return (
              <li
                key={folder.id}
                className="flex min-w-0 shrink items-center gap-1"
              >
                <ChevronRight
                  aria-hidden="true"
                  className="h-3.5 w-3.5 shrink-0"
                />
                <button
                  data-flare-control
                  type="button"
                  onClick={() => onChange(folder.id)}
                  aria-current={last ? 'page' : undefined}
                  title={folder.name}
                  className={cn(
                    'max-w-56 truncate rounded px-1 hover:text-foreground focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-ring focus-visible:ring-offset-2 focus-visible:ring-offset-background',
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
          className="-mr-3 shrink-0 gap-2"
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
            {folder.fileCount} {folder.fileCount === 1 ? 'file' : 'files'}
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
