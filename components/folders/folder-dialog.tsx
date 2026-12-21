'use client'

import { useEffect, useRef, useState } from 'react'

import { Check, Copy, ExternalLink, Link2, Loader2, Lock } from 'lucide-react'

import { useDeleteFilesOption } from '@/components/delete-files-option'
import { FolderPicker } from '@/components/folders/folder-picker'
import { movedFolderToast } from '@/components/folders/folder-words'
import { Button } from '@/components/ui/button'
import {
  Dialog,
  DialogContent,
  DialogDescription,
  DialogFooter,
  DialogHeader,
  DialogTitle,
} from '@/components/ui/dialog'
import { Input } from '@/components/ui/input'
import { Label } from '@/components/ui/label'

import { copyText, copyWhenReady } from '@/lib/client/clipboard'
import { apiRequest } from '@/lib/client/request'
import { sharedFolderUrl } from '@/lib/files/urls'
import {
  FOLDER_NAME_MAX_LENGTH,
  type FolderView,
} from '@/lib/folders/constants'
import { folderTreeIds } from '@/lib/folders/tree'

import { FOLDER_REQUEST_FAILED, useFolders } from '@/hooks/use-folders'
import { useUsedBy } from '@/hooks/use-saved-uses'
import { useToast } from '@/hooks/use-toast'

export type FolderAction =
  | { kind: 'create'; parentId: string | null }
  | { kind: 'rename' | 'move' | 'delete' | 'share'; folder: FolderView }

const TITLES: Record<FolderAction['kind'], string> = {
  create: 'New folder',
  rename: 'Rename folder',
  move: 'Move folder',
  delete: 'Remove this folder?',
  share: 'Share folder',
}

function describe(kind: FolderAction['kind'], existing: FolderView | null) {
  switch (kind) {
    case 'create':
      return 'Files here still appear in All files.'
    case 'rename':
      return `“${existing?.name}”`
    case 'move':
      return `Files and subfolders move with “${existing?.name}”.${existing?.shareToken ? ' Its link keeps working.' : ''}`
    case 'delete':
      return `“${existing?.name}” will be removed.${existing?.shareToken ? ' The folder link stops working.' : ''}`
    default:
      return `The link shows public files directly inside “${existing?.name}”.`
  }
}

/**
 * A focus refresh can revoke or rotate the link while this dialog remains
 * open, so a fresh list replaces the link shown here.
 */
function useShareToken(
  fresh: boolean,
  current: FolderView | undefined,
  existing: FolderView | null
) {
  const serverToken = current?.shareToken ?? null
  const syncKey = fresh ? `token:${serverToken ?? ''}` : 'stale'
  const [token, setToken] = useState(() =>
    fresh ? serverToken : (existing?.shareToken ?? null)
  )
  const [copiedToken, setCopiedToken] = useState<string | null>(null)
  const [syncedKey, setSyncedKey] = useState(syncKey)
  if (syncedKey !== syncKey) {
    setSyncedKey(syncKey)
    if (fresh) {
      setToken(serverToken)
    }
  }
  return [
    token,
    setToken,
    !!token && token === copiedToken,
    setCopiedToken,
  ] as const
}

/** Unavailable means the folder (or the parent to create in) is gone. */
function isUnavailable(
  action: FolderAction,
  folders: FolderView[],
  current: FolderView | undefined
) {
  if (action.kind !== 'create') return !current
  return (
    !!action.parentId &&
    !folders.some((folder) => folder.id === action.parentId)
  )
}

/** The dialog's one request at a time, and what the last one failed with. */
function useFolderRequest(blocked: boolean) {
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const run = async (operation: () => Promise<void>) => {
    if (busy || blocked) return
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (error) {
      setError(
        error instanceof Error
          ? error.message
          : 'Couldn’t update this folder. Try again.'
      )
    }
    setBusy(false)
  }
  return { busy, error, run }
}

/** What each kind of panel is given to do its part. */
type PanelProps = {
  request: ReturnType<typeof useFolderRequest>
  /** The folder, or the parent a new one goes in, is gone. */
  blocked: boolean
  onClose: () => void
}

type FolderEvents = {
  onCreated: (folder: FolderView) => void
  /** The folder as it was, before it went under another parent. */
  onMoved?: (folder: FolderView) => void
  onDeleted: (folder: FolderView) => void
}

export function FolderDialog({
  action,
  onClose,
  returnFocus,
  ...events
}: FolderEvents & {
  action: FolderAction
  onClose: () => void
  /** What takes the focus as the dialog closes, such as what opened it. */
  returnFocus?: () => HTMLElement | null
}) {
  const { folders, loading, error: loadError } = useFolders()
  const snapshot = action.kind === 'create' ? null : action.folder
  const current = folders.find((folder) => folder.id === snapshot?.id)
  const fresh = !loading && !loadError
  const unavailable = fresh && isUnavailable(action, folders, current)
  const request = useFolderRequest(unavailable)
  // The destination list is making a new folder, which closing waits for.
  const [saving, setSaving] = useState(false)
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !request.busy && !saving) onClose()
      }}
    >
      <DialogContent
        className="max-w-md"
        onCloseAutoFocus={(event) => {
          const back = returnFocus?.()
          if (!back) return
          event.preventDefault()
          back.focus()
        }}
      >
        <DialogHeader>
          <DialogTitle>{TITLES[action.kind]}</DialogTitle>
          <DialogDescription className="break-words">
            {describe(action.kind, current ?? snapshot)}
          </DialogDescription>
        </DialogHeader>
        {unavailable && (
          <UnavailableNotice creating={action.kind === 'create'} />
        )}
        <FolderPanel
          action={action}
          current={current}
          fresh={fresh}
          saving={saving}
          onSaving={setSaving}
          request={request}
          blocked={unavailable}
          onClose={onClose}
          {...events}
        />
      </DialogContent>
    </Dialog>
  )
}

/** The fields and buttons for what the dialog was opened to do. */
function FolderPanel({
  action,
  current,
  fresh,
  saving,
  onSaving,
  onCreated,
  onMoved,
  onDeleted,
  ...panel
}: PanelProps &
  FolderEvents & {
    action: FolderAction
    /** The folder as the list has it now, when it does. */
    current: FolderView | undefined
    /** The list has loaded, so `current` is what the server holds. */
    fresh: boolean
    saving: boolean
    onSaving: (saving: boolean) => void
  }) {
  if (action.kind === 'create')
    return (
      <FolderNamePanel
        {...panel}
        existing={null}
        parentId={action.parentId}
        onCreated={onCreated}
      />
    )
  const folder = current ?? action.folder
  switch (action.kind) {
    case 'rename':
      return (
        <FolderNamePanel
          {...panel}
          existing={folder}
          parentId={null}
          onCreated={onCreated}
        />
      )
    case 'move':
      return (
        <FolderMovePanel
          {...panel}
          folder={folder}
          saving={saving}
          onSaving={onSaving}
          onMoved={onMoved}
        />
      )
    case 'delete':
      return (
        <FolderDeletePanel {...panel} folder={folder} onDeleted={onDeleted} />
      )
    default:
      return (
        <FolderSharePanel
          {...panel}
          folder={folder}
          current={current}
          fresh={fresh}
        />
      )
  }
}

function FormError({ error }: { error: string }) {
  if (!error) return null
  return (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  )
}

/** Create and rename: the name, and the request that saves it. */
function FolderNamePanel({
  existing,
  parentId,
  request,
  blocked,
  onClose,
  onCreated,
}: PanelProps & {
  /** The folder to rename; null to make one inside `parentId`. */
  existing: FolderView | null
  parentId: string | null
  onCreated: (folder: FolderView) => void
}) {
  const { changed } = useFolders()
  const { toast } = useToast()
  const [name, setName] = useState(existing?.name ?? '')
  const { busy } = request
  const save = () =>
    request.run(async () => {
      const folder = await apiRequest<FolderView>(
        existing ? `/api/folders/${existing.id}` : '/api/folders',
        {
          method: existing ? 'PATCH' : 'POST',
          body: { name: name.trim(), ...(!existing && { parentId }) },
          fallback: FOLDER_REQUEST_FAILED,
        }
      )
      const loaded = changed()
      toast({ title: existing ? 'Folder renamed' : 'Folder created' })
      if (!existing) {
        await loaded
        onCreated(folder)
      }
      onClose()
    })
  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault()
        void save()
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="folder-name">Folder name</Label>
        <Input
          id="folder-name"
          autoFocus
          value={name}
          onChange={(event) => setName(event.target.value)}
          maxLength={FOLDER_NAME_MAX_LENGTH}
          disabled={busy}
          placeholder="e.g. Marketing assets"
        />
      </div>
      <FormError error={request.error} />
      <DialogFooter>
        <Button
          type="button"
          variant="outline"
          disabled={busy}
          onClick={onClose}
        >
          Cancel
        </Button>
        <Button type="submit" disabled={busy || blocked || !name.trim()}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {existing ? 'Save name' : 'Create folder'}
        </Button>
      </DialogFooter>
    </form>
  )
}

/**
 * Where the folder goes: the folder list, with the folder itself and
 * everything inside it left out. The row with the check is where it is now.
 * Choosing a row moves the folder there: no second button.
 */
function FolderMovePanel({
  folder,
  saving,
  onSaving,
  request,
  blocked,
  onClose,
  onMoved,
}: PanelProps & {
  folder: FolderView
  /** The list is making a new folder, which leaving waits for. */
  saving: boolean
  onSaving: (saving: boolean) => void
  onMoved?: (folder: FolderView) => void
}) {
  const { folders, changed } = useFolders()
  const { toast } = useToast()
  // The list as it is now, for a move that began before it last loaded.
  const listed = useRef(folders)
  useEffect(() => {
    listed.current = folders
  })
  const move = (parentId: string | null) =>
    request.run(async () => {
      if (parentId === folder.parentId) return onClose()
      await apiRequest<FolderView>(`/api/folders/${folder.id}`, {
        method: 'PATCH',
        body: { parentId },
        fallback: FOLDER_REQUEST_FAILED,
      })
      void changed()
      onMoved?.(folder)
      toast(movedFolderToast(listed.current, parentId))
      onClose()
    })
  return (
    <div className="space-y-5">
      <FolderPicker
        label="Move to"
        framed
        // A new folder goes beside this one, and this one inside it.
        nest
        noFolder="Top level"
        exclude={[folder.id]}
        value={folder.parentId}
        onChange={(parentId) => void move(parentId)}
        disabled={request.busy || blocked}
        onCreating={(state) => onSaving(state === 'saving')}
      />
      <FormError error={request.error} />
      <DialogFooter>
        {/* The new folder is on its way and the move follows it: too late
            to leave. */}
        <Button
          variant="outline"
          disabled={request.busy || saving}
          onClick={onClose}
        >
          Cancel
        </Button>
      </DialogFooter>
    </div>
  )
}

/** The folder's link: making it, copying it, and turning it off. */
function ShareActions({
  shared,
  busy,
  blocked,
  onClose,
  share,
}: Pick<PanelProps, 'blocked' | 'onClose'> & {
  shared: boolean
  busy: boolean
  share: (sharing: boolean) => void
}) {
  return (
    <DialogFooter>
      {shared && (
        <Button
          variant="outline"
          className="text-destructive hover:text-destructive"
          disabled={busy || blocked}
          onClick={() => void share(false)}
        >
          Disable link
        </Button>
      )}
      <Button
        variant={shared ? 'default' : 'outline'}
        disabled={busy}
        onClick={onClose}
      >
        {shared ? 'Done' : 'Cancel'}
      </Button>
      {!shared && (
        <Button disabled={busy || blocked} onClick={() => void share(true)}>
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Create and copy link
        </Button>
      )}
    </DialogFooter>
  )
}

function FolderSharePanel({
  folder,
  current,
  fresh,
  request,
  blocked,
  onClose,
}: PanelProps & {
  folder: FolderView
  current: FolderView | undefined
  fresh: boolean
}) {
  const { changed } = useFolders()
  const { toast } = useToast()
  const [token, setToken, copied, setCopiedToken] = useShareToken(
    fresh,
    current,
    folder
  )
  const { busy } = request
  const shareUrl =
    token && typeof window !== 'undefined'
      ? sharedFolderUrl(token, { origin: window.location.origin })
      : ''
  function reportCopy(linkToken: string, success: boolean) {
    setCopiedToken(success ? linkToken : null)
    if (!success)
      throw new Error(
        'Link active. Select the folder link to copy it manually.'
      )
  }
  const share = (sharing: boolean) =>
    request.run(async () => {
      const saving = apiRequest<FolderView>(`/api/folders/${folder.id}`, {
        method: 'PATCH',
        body: { sharing },
        fallback: FOLDER_REQUEST_FAILED,
      })
      // Ask for clipboard access during the click, before the link arrives.
      const copying = sharing
        ? copyWhenReady(
            saving.then(({ shareToken }) => {
              if (!shareToken) throw new Error(FOLDER_REQUEST_FAILED)
              return sharedFolderUrl(shareToken, {
                origin: window.location.origin,
              })
            })
          )
        : null
      const saved = await saving
      setToken(saved.shareToken)
      void changed()
      if (copying && saved.shareToken)
        reportCopy(saved.shareToken, await copying)
      else toast({ title: 'Folder link disabled' })
    })
  return (
    <div className="space-y-5">
      <div className="rounded-xl border bg-muted/30 p-4">
        <p className="flex items-center gap-2 text-sm font-medium">
          {token ? (
            <Link2 className="h-4 w-4 text-primary" />
          ) : (
            <Lock className="h-4 w-4" />
          )}
          {token ? 'Anyone with the link' : 'No active link'}
        </p>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          New public files appear automatically. Private files and subfolders
          stay hidden. Protected files still require a password.
        </p>
      </div>
      {token && (
        <div className="space-y-2">
          <Label htmlFor="folder-share-link">Folder link</Label>
          <div className="flex gap-2">
            <Input
              id="folder-share-link"
              value={shareUrl}
              readOnly
              onFocus={(event) => event.target.select()}
            />
            <Button
              variant="outline"
              size="icon"
              aria-label="Copy folder link"
              disabled={busy || blocked}
              onClick={() =>
                void request.run(async () =>
                  reportCopy(token, await copyText(shareUrl))
                )
              }
            >
              {copied ? (
                <Check className="h-4 w-4" />
              ) : (
                <Copy className="h-4 w-4" />
              )}
            </Button>
          </div>
          <a
            className="inline-flex items-center gap-1 text-sm text-primary underline-offset-4 hover:underline"
            href={shareUrl}
            target="_blank"
            rel="noopener noreferrer"
          >
            Open shared folder
            <ExternalLink className="h-3.5 w-3.5" />
          </a>
          {copied && (
            <p role="status" className="text-xs text-muted-foreground">
              Link copied
            </p>
          )}
        </div>
      )}
      <FormError error={request.error} />
      <ShareActions
        shared={Boolean(token)}
        busy={busy}
        blocked={blocked}
        onClose={onClose}
        share={share}
      />
    </div>
  )
}

function UnavailableNotice({ creating }: { creating: boolean }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {creating
        ? 'Parent folder unavailable. Close this dialog and choose another.'
        : 'Folder unavailable. Close this dialog to return to your files.'}
    </p>
  )
}

function FolderDeletePanel({
  folder,
  request,
  blocked,
  onClose,
  onDeleted,
}: PanelProps & {
  folder: FolderView
  onDeleted: (folder: FolderView) => void
}) {
  const { folders, changed } = useFolders()
  const { toast } = useToast()
  const { busy } = request
  const ids = folderTreeIds(folder.id, folders)
  const count = folders.reduce(
    (total, item) => total + (ids.has(item.id) ? item.fileCount : 0),
    0
  )
  const { option, deleting, query } = useDeleteFilesOption(
    'folder',
    count,
    busy,
    ids.size - 1
  )
  const usedBy = useUsedBy(
    deleting ? { folderIds: ids } : { folderId: folder.id }
  )
  const parentShared = !!folders.find(({ id }) => id === folder.parentId)
    ?.shareToken
  const remove = () =>
    request.run(async () => {
      await apiRequest(`/api/folders/${folder.id}${query}`, {
        method: 'DELETE',
        fallback: FOLDER_REQUEST_FAILED,
      })
      void changed()
      onDeleted(folder)
      toast({
        title: deleting ? 'Folder and contents deleted' : 'Folder removed',
      })
      onClose()
    })
  return (
    <>
      {usedBy && <p className="break-words text-sm">{usedBy}</p>}
      {option}
      {!deleting && (
        <p className="text-sm text-muted-foreground">
          {folder.parentId
            ? 'Files and subfolders move to the parent folder.'
            : 'Files become unfiled. Subfolders move to the top level.'}
        </p>
      )}
      {parentShared && !deleting && (
        <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground dark:bg-accent dark:text-accent-foreground">
          The parent folder is shared. Its link will show the public files moved
          there.
        </p>
      )}
      <FormError error={request.error} />
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onClose}>
          Keep folder
        </Button>
        <Button
          variant="destructive"
          disabled={busy || blocked}
          onClick={() => void remove()}
        >
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          {deleting
            ? 'Delete folder and contents'
            : 'Remove folder, keep files'}
        </Button>
      </DialogFooter>
    </>
  )
}
