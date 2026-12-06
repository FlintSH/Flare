'use client'

import { useState } from 'react'

import { Check, Copy, ExternalLink, Link2, Loader2, Lock } from 'lucide-react'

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

import { apiRequest } from '@/lib/client/request'
import { sharedFolderUrl } from '@/lib/files/urls'
import { FOLDER_NAME_MAX_LENGTH, type FolderView } from '@/lib/folders/schema'

import { FOLDER_REQUEST_FAILED, useFolders } from '@/hooks/use-folders'
import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'

export type FolderAction =
  | { kind: 'create'; parentId: string | null }
  | { kind: 'rename' | 'delete' | 'share'; folder: FolderView }

const TITLES: Record<FolderAction['kind'], string> = {
  create: 'New folder',
  rename: 'Rename folder',
  delete: 'Remove this folder?',
  share: 'Share folder',
}

function describe(kind: FolderAction['kind'], existing: FolderView | null) {
  switch (kind) {
    case 'create':
      return 'Files in a folder still appear in All files.'
    case 'rename':
      return `“${existing?.name}”`
    case 'delete':
      return `“${existing?.name}” will be removed. Its files and subfolders move ${existing?.parentId ? 'up to the parent folder' : 'out of this folder'}. Its folder link stops working. No files are deleted.`
    default:
      return `Share the public files directly inside “${existing?.name}” with one link.`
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
  const [copied, setCopied] = useState(false)
  const [syncedKey, setSyncedKey] = useState(syncKey)
  if (syncedKey !== syncKey) {
    setSyncedKey(syncKey)
    if (fresh) {
      setToken(serverToken)
      setCopied(false)
    }
  }
  return [token, setToken, copied, setCopied] as const
}

function saveFolder(
  action: FolderAction,
  existing: FolderView | null,
  name: string
) {
  return apiRequest<FolderView>(
    existing ? `/api/folders/${existing.id}` : '/api/folders',
    {
      method: existing ? 'PATCH' : 'POST',
      body: {
        name: name.trim(),
        ...(action.kind === 'create' && { parentId: action.parentId }),
      },
      fallback: FOLDER_REQUEST_FAILED,
    }
  )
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

export function FolderDialog({
  action,
  onClose,
  onCreated,
  onDeleted,
}: {
  action: FolderAction
  onClose: () => void
  onCreated: (folder: FolderView) => void
  onDeleted: (folder: FolderView) => void
}) {
  const { folders, loading, error: loadError, changed } = useFolders()
  const snapshot = action.kind === 'create' ? null : action.folder
  const current = folders.find((folder) => folder.id === snapshot?.id)
  const existing = current ?? snapshot
  const unavailable =
    !loading && !loadError && isUnavailable(action, folders, current)
  const { toast } = useToast()
  const sharingOn = usePermissions().can('folders.share')
  const [name, setName] = useState(existing?.name ?? '')
  const [token, setToken, copied, setCopied] = useShareToken(
    !loading && !loadError,
    current,
    existing
  )
  const [busy, setBusy] = useState(false)
  const [error, setError] = useState('')
  const shareUrl =
    token && typeof window !== 'undefined'
      ? sharedFolderUrl(token, { origin: window.location.origin })
      : ''
  const parentShared = !!folders.find(
    (folder) => folder.id === existing?.parentId
  )?.shareToken
  const run = async (operation: () => Promise<void>) => {
    if (busy || unavailable) return
    setBusy(true)
    setError('')
    try {
      await operation()
    } catch (error) {
      setError(
        error instanceof Error ? error.message : 'Couldn’t update this folder.'
      )
    }
    setBusy(false)
  }
  const save = () =>
    run(async () => {
      const folder = await saveFolder(action, existing, name)
      const loaded = changed()
      toast({ title: existing ? 'Folder renamed' : 'Folder created' })
      if (!existing) {
        await loaded
        onCreated(folder)
      }
      onClose()
    })
  const remove = () =>
    run(async () => {
      if (!existing) return
      await apiRequest(`/api/folders/${existing.id}`, {
        method: 'DELETE',
        fallback: FOLDER_REQUEST_FAILED,
      })
      void changed()
      onDeleted(existing)
      toast({ title: 'Folder removed' })
      onClose()
    })
  const share = (sharing: boolean) =>
    run(async () => {
      if (!existing) return
      const folder = await apiRequest<FolderView>(
        `/api/folders/${existing.id}`,
        { method: 'PATCH', body: { sharing }, fallback: FOLDER_REQUEST_FAILED }
      )
      setToken(folder.shareToken)
      setCopied(false)
      void changed()
      toast({ title: sharing ? 'Folder link created' : 'Folder link disabled' })
    })
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open && !busy) onClose()
      }}
    >
      <DialogContent className="max-w-md">
        <DialogHeader>
          <DialogTitle>{TITLES[action.kind]}</DialogTitle>
          <DialogDescription className="break-words">
            {describe(action.kind, existing)}
          </DialogDescription>
        </DialogHeader>
        {unavailable && (
          <UnavailableNotice creating={action.kind === 'create'} />
        )}
        {(action.kind === 'create' || action.kind === 'rename') && (
          <FolderNameForm
            name={name}
            onNameChange={setName}
            busy={busy}
            blocked={unavailable}
            error={error}
            submitLabel={existing ? 'Save name' : 'Create folder'}
            onSubmit={() => void save()}
            onClose={onClose}
          />
        )}
        {action.kind === 'delete' && (
          <FolderDeletePanel
            parentShared={parentShared}
            busy={busy}
            blocked={unavailable}
            error={error}
            onRemove={() => void remove()}
            onClose={onClose}
          />
        )}
        {action.kind === 'share' && (
          <FolderSharePanel
            token={token}
            canCreate={sharingOn}
            shareUrl={shareUrl}
            copied={copied}
            busy={busy}
            blocked={unavailable}
            error={error}
            onCopy={() =>
              void run(async () => {
                await navigator.clipboard.writeText(shareUrl)
                setCopied(true)
              })
            }
            onToggle={() => void share(!token)}
            onClose={onClose}
          />
        )}
      </DialogContent>
    </Dialog>
  )
}

function FormError({ error }: { error: string }) {
  if (!error) return null
  return (
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  )
}

function FolderNameForm({
  name,
  onNameChange,
  busy,
  blocked,
  error,
  submitLabel,
  onSubmit,
  onClose,
}: {
  name: string
  onNameChange: (name: string) => void
  busy: boolean
  blocked: boolean
  error: string
  submitLabel: string
  onSubmit: () => void
  onClose: () => void
}) {
  return (
    <form
      className="space-y-5"
      onSubmit={(event) => {
        event.preventDefault()
        onSubmit()
      }}
    >
      <div className="space-y-2">
        <Label htmlFor="folder-name">Folder name</Label>
        <Input
          id="folder-name"
          autoFocus
          value={name}
          onChange={(event) => onNameChange(event.target.value)}
          maxLength={FOLDER_NAME_MAX_LENGTH}
          disabled={busy}
          placeholder="e.g. Marketing assets"
        />
      </div>
      <FormError error={error} />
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
          {submitLabel}
        </Button>
      </DialogFooter>
    </form>
  )
}

function FolderSharePanel({
  token,
  canCreate,
  shareUrl,
  copied,
  busy,
  blocked,
  error,
  onCopy,
  onToggle,
  onClose,
}: {
  token: string | null
  /** False while the instance has Folder sharing turned off. */
  canCreate: boolean
  shareUrl: string
  copied: boolean
  busy: boolean
  blocked: boolean
  error: string
  onCopy: () => void
  onToggle: () => void
  onClose: () => void
}) {
  return (
    <div className="space-y-5">
      <div className="rounded-xl border bg-muted/30 p-4">
        <p className="flex items-center gap-2 text-sm font-medium">
          {token ? (
            <Link2 className="h-4 w-4 text-primary" />
          ) : (
            <Lock className="h-4 w-4" />
          )}
          {token ? 'Anyone with the link' : 'Only you can browse this folder'}
        </p>
        <p className="mt-2 text-sm leading-6 text-muted-foreground">
          Private files and subfolders stay hidden. Password-protected files
          still need their password. Adding public files to this folder adds
          them to the shared page.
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
              onClick={onCopy}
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
      {!token && !canCreate && (
        <p className="text-sm text-muted-foreground">
          Folder sharing is turned off on this instance.
        </p>
      )}
      <FormError error={error} />
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onClose}>
          Done
        </Button>
        {(token || canCreate) && (
          <Button
            variant={token ? 'destructive' : 'default'}
            disabled={busy || blocked}
            onClick={onToggle}
          >
            {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
            {token ? 'Disable link' : 'Create share link'}
          </Button>
        )}
      </DialogFooter>
    </div>
  )
}

function UnavailableNotice({ creating }: { creating: boolean }) {
  return (
    <p role="alert" className="text-sm text-destructive">
      {creating
        ? 'The parent folder is no longer available. Close this dialog and choose another folder.'
        : 'This folder is no longer available. Close this dialog to return to your files.'}
    </p>
  )
}

function FolderDeletePanel({
  parentShared,
  busy,
  blocked,
  error,
  onRemove,
  onClose,
}: {
  parentShared: boolean
  busy: boolean
  blocked: boolean
  error: string
  onRemove: () => void
  onClose: () => void
}) {
  return (
    <>
      {parentShared && (
        <p className="rounded-lg bg-muted p-3 text-sm text-muted-foreground dark:bg-accent dark:text-accent-foreground">
          The parent folder has a share link. Public files moved into it will
          appear on its shared page.
        </p>
      )}
      <FormError error={error} />
      <DialogFooter>
        <Button variant="outline" disabled={busy} onClick={onClose}>
          Keep folder
        </Button>
        <Button
          variant="destructive"
          disabled={busy || blocked}
          onClick={onRemove}
        >
          {busy && <Loader2 className="mr-2 h-4 w-4 animate-spin" />}
          Remove folder, keep files
        </Button>
      </DialogFooter>
    </>
  )
}
