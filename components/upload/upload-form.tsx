'use client'

import {
  type ReactNode,
  useCallback,
  useEffect,
  useEffectEvent,
  useMemo,
  useRef,
  useState,
} from 'react'

import Link from 'next/link'
import { useRouter, useSearchParams } from 'next/navigation'

import {
  AlertCircle,
  ChevronRight,
  Copy,
  EyeOff,
  Folder,
  ListX,
  MoreHorizontal,
  Plus,
  RotateCw,
  Share2,
  Upload,
} from 'lucide-react'

import {
  AlertDialog,
  AlertDialogAction,
  AlertDialogCancel,
  AlertDialogContent,
  AlertDialogDescription,
  AlertDialogFooter,
  AlertDialogHeader,
  AlertDialogTitle,
} from '@/components/ui/alert-dialog'
import { Button } from '@/components/ui/button'
import {
  DropdownMenu,
  DropdownMenuContent,
  DropdownMenuItem,
  DropdownMenuTrigger,
} from '@/components/ui/dropdown-menu'

import { copyText } from '@/lib/client/clipboard'
import { handOff, onHandoff, takeHandoff } from '@/lib/client/handoff'
import { claimPaste } from '@/lib/client/paste-claim'
import { apiRequest } from '@/lib/client/request'
import { folderDestination, libraryHref } from '@/lib/library/contract'
import { loneLink } from '@/lib/paste/insights'
import { expiryLabel, pinnedUploadOptions } from '@/lib/uploads/choices'
import { namePastedFile, pasteBelongsElsewhere } from '@/lib/uploads/clipboard'
import { type LinkFormat, formatLink } from '@/lib/uploads/link-formats'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'
import { formatSpeed } from '@/lib/uploads/speed'
import type { TrayFile, TrayOutcome, UploadTray } from '@/lib/uploads/tray'
import { cn, formatBytes } from '@/lib/utils'

import { useHydrated } from '@/hooks/use-hydrated'
import { usePermissions } from '@/hooks/use-permissions'
import { useToast } from '@/hooks/use-toast'
import { useUploadTray } from '@/hooks/use-upload-tray'

import { LinkFormatMenu, useLinkFormat } from './link-format'
import { UploadOptionsBar } from './options-bar'
import { TrayTile } from './tray-tile'
import { UploadTips, type UploadTipsShown } from './upload-tips'
import { useUploadOptions } from './use-upload-options'

const files = (count: number) => `${count} ${count === 1 ? 'file' : 'files'}`
const links = (count: number) => `${count} ${count === 1 ? 'link' : 'links'}`

/** "about 12 s left", "about 3 min left". */
function remaining(seconds: number) {
  if (!Number.isFinite(seconds) || seconds <= 0) return null
  if (seconds < 60) return `about ${Math.max(1, Math.round(seconds))} s left`
  if (seconds < 3600) return `about ${Math.round(seconds / 60)} min left`
  return `about ${Math.round(seconds / 360) / 10} h left`
}

/** Where a field, a selection or an open dialog or menu owns a copy. */
function copyBelongsElsewhere(event: ClipboardEvent) {
  if (pasteBelongsElsewhere(event.target)) return true
  if (pasteBelongsElsewhere(document.activeElement)) return true
  // An open one: a menu still fading out after closing doesn't count.
  if (
    document.querySelector(
      ':is([role="dialog"], [role="alertdialog"], [role="menu"]):not([data-state="closed"])'
    )
  )
    return true
  const selection = window.getSelection()
  return !!selection && !selection.isCollapsed && !!selection.toString()
}

/** The library's card grid, a little denser. */
const tileGrid = 'grid grid-cols-2 gap-3 sm:grid-cols-3 lg:grid-cols-4'

const textFileName = (file: TrayFile) => file.result?.name ?? file.name

/** The links of these files in a format, one per line. */
const textFor = (rows: readonly TrayFile[], format: LinkFormat) =>
  rows
    .filter((row) => row.result)
    .map((row) =>
      formatLink(format, {
        link: row.result!.link,
        name: textFileName(row),
        type: row.type,
      })
    )
    .join('\n')

type UploadOptions = ReturnType<typeof useUploadOptions>
/** What a file dropped now is uploaded as, or why it has to wait. */
type UploadSettings =
  { options: UploadOptions['options']; outcome: TrayOutcome } | { held: string }

/** What a file dropped now is uploaded as, or why it has to wait. */
function uploadSettings(
  options: UploadOptions,
  savedProfileId: string | null
): UploadSettings {
  if (options.problem) return { held: options.problem }
  if (options.pending) return { held: 'Checking the folder…' }
  const { effective, choices, can: allowed, profiles } = options
  // Visibility, expiration and tags are sent as they stand now, so a
  // profile or default changed while the file waits can't change them.
  // The profile goes by its ID: its naming and page style are read when
  // the file arrives.
  const profileId =
    allowed.chooseProfile && choices.profileId === undefined
      ? // A loaded "no default" is that, not the page's older value.
        profiles.data
        ? profiles.data.defaultProfileId
        : savedProfileId
      : choices.profileId
  const selected = options.folders.selected
  return {
    options: pinnedUploadOptions(
      { ...choices, profileId, password: options.options.password ?? '' },
      effective,
      { share: allowed.share, tag: allowed.tag }
    ),
    outcome: {
      visibility: effective.visibility,
      expires:
        effective.expiry.kind === 'never'
          ? null
          : expiryLabel(effective.expiry, effective.expiryAction),
      password: options.passwordSet,
      folder: selected ? { id: selected.id, name: selected.name } : null,
    },
  }
}

/** Whether a component is still mounted, for work that finishes later. */
function useMounted() {
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return mounted
}

/** Files dropped anywhere on the page; whether some are being dragged now. */
function useDropAnywhere(add: (selected: readonly File[]) => void) {
  const [dragging, setDragging] = useState(false)
  const addDropped = useEffectEvent((dropped: File[]) => add(dropped))
  useEffect(() => {
    let depth = 0
    const carriesFiles = (event: DragEvent) =>
      Array.from(event.dataTransfer?.types ?? []).includes('Files')
    const enter = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      depth += 1
      setDragging(true)
    }
    const leave = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      depth = Math.max(0, depth - 1)
      if (!depth) setDragging(false)
    }
    const over = (event: DragEvent) => {
      if (carriesFiles(event)) event.preventDefault()
    }
    const drop = (event: DragEvent) => {
      if (!carriesFiles(event)) return
      event.preventDefault()
      depth = 0
      setDragging(false)
      addDropped(Array.from(event.dataTransfer?.files ?? []))
    }
    // On `document`, beside the drop zone every dashboard page carries: it
    // stops these events there, so they never reach `window`.
    document.addEventListener('dragenter', enter)
    document.addEventListener('dragleave', leave)
    document.addEventListener('dragover', over)
    document.addEventListener('drop', drop)
    return () => {
      document.removeEventListener('dragenter', enter)
      document.removeEventListener('dragleave', leave)
      document.removeEventListener('dragover', over)
      document.removeEventListener('drop', drop)
    }
  }, [])
  return dragging
}

/**
 * Ctrl/⌘+V adds copied files and screenshots; text and links are offered
 * to the tool they belong to.
 */
function usePasteAnywhere(add: (selected: readonly File[]) => void) {
  const { can } = usePermissions()
  const { toast } = useToast()
  const router = useRouter()
  const canPaste = can('pastes.create')
  const canShorten = can('links.create')
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (pasteBelongsElsewhere(event.target)) return
      const pasted = Array.from(event.clipboardData?.files ?? [])
      if (pasted.length) {
        event.preventDefault()
        const now = new Date()
        add(pasted.map((file) => namePastedFile(file, now)))
        return
      }
      const text = event.clipboardData?.getData('text/plain') ?? ''
      if (!text.trim()) return
      const link = loneLink(text)
      if (link && canShorten) {
        event.preventDefault()
        toast({
          title: 'That’s a link, not a file',
          action: (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                handOff({ kind: 'link', url: link })
                router.push('/dashboard/urls')
              }}
            >
              Shorten it
            </Button>
          ),
        })
      } else if (!link && canPaste) {
        event.preventDefault()
        toast({
          title: 'That’s text, not a file',
          action: (
            <Button
              size="sm"
              variant="outline"
              onClick={() => {
                handOff({ kind: 'text', text })
                router.push('/dashboard/paste')
              }}
            >
              Make a paste
            </Button>
          ),
        })
      }
    }
    const release = claimPaste()
    document.addEventListener('paste', paste)
    return () => {
      release()
      document.removeEventListener('paste', paste)
    }
  }, [add, canPaste, canShorten, router, toast])
}

/** Where the newest batch stands, from its files. */
function batchSummary(trayFiles: readonly TrayFile[], batch: number) {
  const newest = trayFiles.filter((file) => file.batch === batch)
  const done = newest.filter((file) => file.result)
  const sent = newest.reduce(
    (sum, file) =>
      sum +
      (file.status === 'done'
        ? file.size
        : file.status === 'sending'
          ? file.uploaded
          : 0),
    0
  )
  return {
    newest,
    earlier: trayFiles.filter((file) => file.batch !== batch).reverse(),
    done,
    held: newest.filter((file) => file.status === 'held'),
    sending: newest.find((file) => file.status === 'sending'),
    failed: newest.find((file) => file.status === 'failed'),
    failedCount: newest.filter(({ status }) => status === 'failed').length,
    waiting: newest.filter(({ status }) => status === 'waiting').length,
    total: newest.reduce((sum, file) => sum + file.size, 0),
    sent,
    going: newest.some(
      ({ status }) => status === 'waiting' || status === 'sending'
    ),
    publicDone: done.filter(
      (file) => file.outcome?.visibility === 'PUBLIC' && file.result?.id
    ),
    batchFolder: newest.find((file) => file.outcome?.folder)?.outcome?.folder,
    finished: trayFiles.some(
      ({ status }) => status === 'done' || status === 'failed'
    ),
  }
}
type BatchSummary = ReturnType<typeof batchSummary>

/** The batch's heading: where it stands, and the quieter detail beside it. */
function batchStatus(
  {
    held,
    going,
    done,
    failedCount,
    newest,
    sending,
    total,
    sent,
    failed,
    waiting,
  }: BatchSummary,
  paused: boolean
): [string, string | null] {
  if (held.length) return [`${files(held.length)} waiting`, null]
  if (paused) return ['Paused', `${waiting} waiting`]
  if (going)
    return [
      `Uploading ${Math.min(done.length + failedCount + 1, newest.length)} of ${newest.length}`,
      sending?.speed
        ? [
            formatSpeed(sending.speed),
            remaining((total - sent) / sending.speed),
          ]
            .filter(Boolean)
            .join(' · ')
        : null,
    ]
  if (failed)
    return [
      `${done.length} of ${newest.length} uploaded`,
      `${failedCount} failed`,
    ]
  return [`${files(done.length)} uploaded`, formatBytes(total)]
}

/** The label of the button that copies the batch's links. */
function copyLabelFor(done: number, newest: number) {
  if (done < newest) return `Copy ${done} of ${links(newest)}`
  return done === 1 ? 'Copy link' : `Copy ${links(done)}`
}

/** Copying, sharing, deleting and making private, with what each says. */
function useTrayActions(tray: UploadTray, format: LinkFormat) {
  const { toast } = useToast()
  const router = useRouter()
  const mounted = useMounted()
  const [copied, setCopied] = useState<ReadonlySet<number>>(new Set())

  const flash = (keys: readonly number[]) => {
    setCopied(new Set(keys))
    setTimeout(() => {
      if (mounted.current)
        setCopied((current) =>
          keys.every((key) => current.has(key)) ? new Set() : current
        )
    }, 2000)
  }

  const copy = async (rows: readonly TrayFile[], as: LinkFormat = format) => {
    const ready = rows.filter((row) => row.result)
    if (!ready.length) return
    if (await copyText(textFor(ready, as))) {
      flash(ready.map((row) => row.key))
      toast({
        title: ready.length === 1 ? 'Copied' : `${links(ready.length)} copied`,
      })
    } else
      toast({
        variant: 'destructive',
        title: 'Couldn’t copy',
        description: 'Open the file to copy its address.',
      })
  }

  const share = async (done: readonly TrayFile[]) => {
    const text = done.map((row) => row.result!.link).join('\n')
    try {
      await navigator.share(
        done.length === 1 ? { url: done[0]!.result!.link } : { text }
      )
    } catch {
      /* Closing the share sheet is not a failure. */
    }
  }

  const remove = async (file: TrayFile) => {
    const id = file.result?.id
    if (!id) return
    try {
      await apiRequest(`/api/files/${encodeURIComponent(id)}`, {
        method: 'DELETE',
        fallback: 'The file could not be deleted.',
      })
      tray.remove(file.key)
      router.refresh()
      toast({ title: `Deleted ${textFileName(file)}` })
    } catch (failure) {
      toast({
        variant: 'destructive',
        title: 'Couldn’t delete the file',
        description:
          failure instanceof Error ? failure.message : 'Please try again.',
      })
    }
  }

  // The quick fix for a file that went up public by mistake.
  const makePrivate = async (rows: readonly TrayFile[]) => {
    const targets = rows.filter(
      (row) => row.result?.id && row.outcome?.visibility === 'PUBLIC'
    )
    let made = 0
    for (const row of targets) {
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one at a time, stopping at the first file that can't be changed, as its notice says
        await apiRequest(`/api/files/${encodeURIComponent(row.result!.id!)}`, {
          method: 'PATCH',
          body: { visibility: 'PRIVATE' },
          fallback: 'The file could not be made private.',
        })
        tray.amend(row.key, { visibility: 'PRIVATE' })
        made += 1
      } catch (failure) {
        toast({
          variant: 'destructive',
          title: `Couldn’t make ${textFileName(row)} private`,
          description:
            failure instanceof Error ? failure.message : 'Please try again.',
        })
        return
      }
    }
    if (made) {
      router.refresh()
      toast({
        title: made === 1 ? 'Made private' : `${files(made)} made private`,
        description: 'Only you can open them now.',
      })
    }
  }

  return { copied, flash, copy, share, remove, makePrivate }
}

/**
 * Copying with nothing selected (Ctrl/⌘+C, or Edit › Copy) copies the newest
 * batch's links. Returns what it last said, for screen readers.
 */
function useCopyShortcut(
  tray: UploadTray,
  format: LinkFormat,
  flash: (keys: readonly number[]) => void
) {
  const { toast } = useToast()
  const formatRef = useRef(format)
  const flashRef = useRef(flash)
  useEffect(() => {
    formatRef.current = format
    flashRef.current = flash
  })
  const [announcement, setAnnouncement] = useState('')
  useEffect(() => {
    const copying = (event: ClipboardEvent) => {
      if (!event.clipboardData || copyBelongsElsewhere(event)) return
      const state = tray.getState()
      const ready = state.files.filter(
        (file) => file.batch === state.batch && file.result
      )
      if (!ready.length) return
      event.preventDefault()
      event.clipboardData.setData(
        'text/plain',
        textFor(ready, formatRef.current)
      )
      flashRef.current(ready.map((row) => row.key))
      const said =
        ready.length === 1 ? 'Link copied' : `${links(ready.length)} copied`
      setAnnouncement(said)
      toast({ title: said })
    }
    document.addEventListener('copy', copying)
    return () => document.removeEventListener('copy', copying)
  }, [tray, toast])
  return announcement
}

/**
 * The Upload page. Files go up the moment they land, with the settings shown
 * above them, and each turns into its link. Ctrl/⌘+C copies the links of the
 * newest batch. The list lives for the tab, so leaving the page loses nothing.
 */
export function UploadForm({
  maxSize,
  saved,
  folder,
  tips: initialTips = null,
}: {
  maxSize: number
  saved: SavedUploadSettings
  /** The folder a link to Upload names, when it is the account's. */
  folder?: { id: string; name: string } | null
  /** The tips to show while nothing is listed, unless the account hid them. */
  tips?: UploadTipsShown | null
}) {
  const hydrated = useHydrated()
  const mounted = useMounted()
  const searchParams = useSearchParams()
  const requested = folderDestination(searchParams.get('folder'))
  const options = useUploadOptions(
    saved,
    requested
      ? {
          id: requested,
          name: folder?.id === requested ? folder.name : undefined,
        }
      : null
  )
  const { can } = usePermissions()
  const { tray, files: trayFiles, batch, pausedBy } = useUploadTray()
  const [format, setFormat] = useLinkFormat()
  const [refused, setRefused] = useState(0)
  const [deleting, setDeleting] = useState<TrayFile | null>(null)
  const input = useRef<HTMLInputElement>(null)
  const { toast } = useToast()
  const router = useRouter()
  const [tips, setTips] = useState(initialTips)

  const savedProfileId = saved.profile?.id ?? null
  const settings = useMemo(
    () => uploadSettings(options, savedProfileId),
    [options, savedProfileId]
  )
  const settingsRef = useRef(settings)
  useEffect(() => {
    settingsRef.current = settings
  })

  const add = useCallback(
    (selected: readonly File[]) => {
      if (!selected.length) return
      setRefused(tray.add(selected, maxSize, settingsRef.current).length)
    },
    [tray, maxSize]
  )

  // Files handed over by Paste, where they were pasted.
  useEffect(() => {
    // Pasted on Paste: they wait here until the settings are seen.
    const take = () => {
      const handed = takeHandoff('files')
      if (handed)
        setRefused(
          tray.add(handed.files, maxSize, {
            held: 'Check the settings above, then upload.',
          }).length
        )
    }
    take()
    return onHandoff(take)
  }, [tray, maxSize])

  const dragging = useDropAnywhere(add)
  usePasteAnywhere(add)

  const summary = batchSummary(trayFiles, batch)
  const { going, sent, total } = summary

  // The tab says how far along it is, for someone working in another tab.
  useEffect(() => {
    if (!going || !total) return
    const title = document.title
    document.title = `${Math.min(99, Math.floor((sent / total) * 100))}% · ${title}`
    return () => {
      document.title = title
    }
  }, [going, sent, total])

  const actions = useTrayActions(tray, format)
  const announcement = useCopyShortcut(tray, format, actions.flash)

  // Hidden at once and for good. If that can't be saved, the tips come back
  // rather than return unannounced on the next visit.
  const hideTips = async () => {
    const shown = tips
    setTips(null)
    try {
      await apiRequest('/api/profile/tips', {
        method: 'POST',
        body: { hide: 'upload' },
        fallback: 'Your choice could not be saved.',
      })
      // Going back to this page reuses what the server sent before.
      router.refresh()
    } catch (failure) {
      if (!mounted.current) return
      setTips(shown)
      toast({
        variant: 'destructive',
        title: 'Couldn’t hide the tips',
        description:
          failure instanceof Error ? failure.message : 'Please try again.',
      })
    }
  }

  const empty = trayFiles.length === 0
  const canDelete = can('files.delete')

  const rowProps = (file: TrayFile) => ({
    file,
    format,
    copied: actions.copied.has(file.key),
    onCopy: (as: LinkFormat) => void actions.copy([file], as),
    onCancel: () => tray.cancel(file.key),
    onRetry: () => tray.retry(file.key),
    onRemove: () => tray.remove(file.key),
    onDelete:
      canDelete && file.result?.id ? () => setDeleting(file) : undefined,
    onMakePrivate:
      options.can.share &&
      file.result?.id &&
      file.outcome?.visibility === 'PUBLIC'
        ? () => void actions.makePrivate([file])
        : undefined,
  })
  const tile = (file: TrayFile) => (
    <TrayTile key={file.key} {...rowProps(file)} />
  )
  const choose = () => input.current?.click()

  return (
    <div className="space-y-6">
      <input
        ref={input}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          add(Array.from(event.target.files ?? []))
          event.target.value = ''
        }}
      />
      <div
        className={cn(
          'glass-inset overflow-hidden rounded-xl border transition-[border-color,box-shadow] motion-reduce:transition-none',
          dragging &&
            'border-primary shadow-[0_0_0_3px_hsl(var(--primary)/0.15)]'
        )}
      >
        {empty ? (
          <EmptyDropZone
            dragging={dragging}
            maxSize={maxSize}
            onChoose={choose}
            tips={
              tips && <UploadTips shown={tips} onHide={() => void hideTips()} />
            }
          />
        ) : (
          <ChooseMore dragging={dragging} onChoose={choose} />
        )}
        <div className="border-t border-border/60 p-2.5 sm:p-3">
          <UploadOptionsBar state={options} passwordId="upload-password" />
        </div>
      </div>

      {!empty && (
        <section aria-labelledby="upload-batch-heading" className="space-y-3">
          <div className="flex min-h-9 flex-wrap items-center justify-between gap-x-3 gap-y-2">
            <BatchHeading
              summary={summary}
              paused={pausedBy !== null}
              announcement={announcement}
            />
            <BatchActions
              summary={summary}
              tray={tray}
              pausedBy={pausedBy}
              settings={settings}
              format={format}
              onFormat={setFormat}
              copyKey={
                hydrated && /Mac|iPhone|iPad/.test(navigator.userAgent)
                  ? '⌘C'
                  : 'Ctrl+C'
              }
              // The share sheet is for phones and tablets; desktops copy.
              canShare={
                hydrated &&
                typeof navigator.share === 'function' &&
                window.matchMedia('(pointer: coarse)').matches
              }
              canMakePrivate={options.can.share}
              onCopy={() => void actions.copy(summary.done)}
              onShare={() => void actions.share(summary.done)}
              onMakePrivate={() => void actions.makePrivate(summary.publicDone)}
            />
          </div>
          <ul className={tileGrid}>{summary.newest.map(tile)}</ul>
          <EarlierFiles files={summary.earlier} tile={tile} />
        </section>
      )}
      <RefusedNote refused={refused} maxSize={maxSize} />

      <DeleteDialog
        file={deleting}
        onClose={() => setDeleting(null)}
        onDelete={(file) => void actions.remove(file)}
      />
    </div>
  )
}

/** Nothing listed yet: where to drop or choose files, and the tips. */
function EmptyDropZone({
  dragging,
  maxSize,
  onChoose,
  tips,
}: {
  dragging: boolean
  maxSize: number
  onChoose: () => void
  tips: ReactNode
}) {
  return (
    <div
      className={cn(
        // Pressed into the pane: its lower lip catches the light.
        'glass-well flex flex-col items-center [--tw-shadow:var(--dropzone-shadow)] justify-center px-4 py-12 text-center transition-colors motion-reduce:transition-none sm:py-16',
        dragging && 'bg-primary/5'
      )}
    >
      <span
        className={cn(
          'glass-raised mb-4 flex h-12 w-12 items-center justify-center rounded-full border border-border/60 text-muted-foreground transition-transform motion-reduce:transition-none',
          dragging && 'scale-110 bg-primary text-primary-foreground'
        )}
      >
        <Upload className="h-5 w-5" aria-hidden="true" />
      </span>
      <h2 className="text-balance text-lg font-semibold tracking-tight [@media(pointer:coarse)]:sr-only">
        {/* Touch has nothing to drop: the button says it. */}
        {dragging ? 'Drop to upload' : 'Drop, paste or choose files'}
      </h2>
      <Button
        type="button"
        className="mt-4 [@media(pointer:coarse)]:mt-0"
        onClick={onChoose}
      >
        <Plus className="h-4 w-4" aria-hidden="true" />
        Choose files
      </Button>
      <p className="mt-2 text-xs text-muted-foreground">
        Up to {formatBytes(maxSize)} each
      </p>
      {tips}
    </div>
  )
}

/** Files are listed: a slimmer row to add more. */
function ChooseMore({
  dragging,
  onChoose,
}: {
  dragging: boolean
  onChoose: () => void
}) {
  return (
    <button
      type="button"
      onClick={onChoose}
      className={cn(
        'flex min-h-14 w-full items-center gap-2 px-3 text-left text-sm outline-none transition-colors hover:bg-muted/20 focus-visible:bg-muted/20 focus-visible:ring-2 focus-visible:ring-inset focus-visible:ring-ring motion-reduce:transition-none sm:px-4',
        dragging ? 'bg-primary/5 text-primary' : 'text-muted-foreground'
      )}
    >
      <Plus className="h-4 w-4 shrink-0" aria-hidden="true" />
      {dragging ? (
        <span className="font-medium">Drop to upload</span>
      ) : (
        <>
          <span className="font-medium text-foreground">Choose more files</span>
          <span className="hidden sm:inline [@media(pointer:coarse)]:hidden">
            or drop and paste them anywhere
          </span>
        </>
      )}
    </button>
  )
}

function BatchHeading({
  summary,
  paused,
  announcement,
}: {
  summary: BatchSummary
  paused: boolean
  announcement: string
}) {
  const { failed, going, held, done, newest } = summary
  const [status, detail] = batchStatus(summary, paused)
  return (
    <>
      <h2
        id="upload-batch-heading"
        className="min-w-0 text-base font-semibold tracking-tight tabular-nums"
      >
        {status}
        {detail && (
          <span
            className={cn(
              'ml-2 text-xs font-normal tracking-normal',
              failed && !going && !held.length && !paused
                ? 'font-medium text-destructive'
                : 'text-muted-foreground'
            )}
          >
            <span className="sr-only">, </span>
            {detail}
          </span>
        )}
      </h2>
      <p className="sr-only" aria-live="polite">
        {done.length
          ? `${done.length} of ${files(newest.length)} uploaded`
          : ''}
      </p>
      <p className="sr-only" aria-live="polite">
        {announcement}
      </p>
    </>
  )
}

/** What the batch can do: open its folder, resume, upload, copy, clear. */
function BatchActions({
  summary,
  tray,
  pausedBy,
  settings,
  format,
  onFormat,
  copyKey,
  canShare,
  canMakePrivate,
  onCopy,
  onShare,
  onMakePrivate,
}: {
  summary: BatchSummary
  tray: UploadTray
  pausedBy: number | null
  settings: UploadSettings
  format: LinkFormat
  onFormat: (format: LinkFormat) => void
  copyKey: string
  canShare: boolean
  canMakePrivate: boolean
  onCopy: () => void
  onShare: () => void
  onMakePrivate: () => void
}) {
  const { batchFolder, done, held, newest, finished } = summary
  return (
    <div className="flex w-full flex-wrap items-center gap-1.5 sm:w-auto">
      {batchFolder && done.length > 0 && (
        <Button asChild variant="ghost" className="px-3">
          <Link href={libraryHref({ folder: batchFolder.id })}>
            <Folder className="h-4 w-4" aria-hidden="true" />
            Open {batchFolder.name}
          </Link>
        </Button>
      )}
      {pausedBy !== null && (
        <Button
          variant="outline"
          className="px-3"
          onClick={() => tray.retry(pausedBy)}
        >
          <RotateCw className="h-4 w-4" aria-hidden="true" />
          Resume
        </Button>
      )}
      {held.length > 0 ? (
        <Button
          className="px-3"
          disabled={'held' in settings}
          onClick={() => tray.release(settings)}
        >
          <Upload className="h-4 w-4" aria-hidden="true" />
          Upload {files(held.length)}
        </Button>
      ) : (
        done.length > 0 && (
          <div className="flex flex-1 items-center sm:flex-none">
            <Button
              className="flex-1 rounded-r-none px-3 focus-visible:z-10 sm:flex-none"
              onClick={onCopy}
            >
              <Copy className="h-4 w-4" aria-hidden="true" />
              {copyLabelFor(done.length, newest.length)}
              <kbd className="ml-0.5 hidden font-sans text-[11px] font-normal leading-4 opacity-60 [@media(pointer:fine)]:sm:inline">
                {copyKey}
              </kbd>
            </Button>
            <LinkFormatMenu format={format} onChange={onFormat} attached />
          </div>
        )
      )}
      {finished && (
        <Button
          variant="ghost"
          className="px-3 text-muted-foreground max-sm:hidden"
          onClick={() => tray.clear()}
          title="Uploaded files stay in your library"
        >
          Clear list
        </Button>
      )}
      <BatchMenu
        summary={summary}
        canShare={canShare}
        canMakePrivate={canMakePrivate}
        onShare={onShare}
        onMakePrivate={onMakePrivate}
        onClear={() => tray.clear()}
      />
    </div>
  )
}

/** More for the batch; on phones Clear list moves in here, beside Copy. */
function BatchMenu({
  summary: { done, publicDone, finished },
  canShare,
  canMakePrivate,
  onShare,
  onMakePrivate,
  onClear,
}: {
  summary: BatchSummary
  canShare: boolean
  canMakePrivate: boolean
  onShare: () => void
  onMakePrivate: () => void
  onClear: () => void
}) {
  const sharing = canShare && done.length > 0
  const privatising = canMakePrivate && publicDone.length > 0
  const batchMenu = sharing || privatising
  if (!batchMenu && !finished) return null
  return (
    <DropdownMenu modal={false}>
      <DropdownMenuTrigger asChild>
        <Button
          variant="ghost"
          size="icon"
          className={cn(
            'h-9 w-9 data-[state=open]:bg-accent',
            !batchMenu && 'sm:hidden'
          )}
          aria-label="More for this list"
        >
          <MoreHorizontal className="h-4 w-4" aria-hidden="true" />
        </Button>
      </DropdownMenuTrigger>
      <DropdownMenuContent align="end" className="w-56">
        {sharing && (
          <DropdownMenuItem onSelect={onShare}>
            <Share2 className="h-4 w-4" aria-hidden="true" />
            Share…
          </DropdownMenuItem>
        )}
        {privatising && (
          <DropdownMenuItem onSelect={onMakePrivate}>
            <EyeOff className="h-4 w-4" aria-hidden="true" />
            {publicDone.length === 1
              ? 'Make private'
              : `Make ${publicDone.length} private`}
          </DropdownMenuItem>
        )}
        {finished && (
          <DropdownMenuItem className="sm:hidden" onSelect={onClear}>
            <ListX className="h-4 w-4" aria-hidden="true" />
            Clear list
          </DropdownMenuItem>
        )}
      </DropdownMenuContent>
    </DropdownMenu>
  )
}

function EarlierFiles({
  files: earlier,
  tile,
}: {
  files: readonly TrayFile[]
  tile: (file: TrayFile) => ReactNode
}) {
  if (!earlier.length) return null
  return (
    <details className="group !mt-6 border-t border-border/60 pt-4">
      <summary className="flex cursor-pointer list-none items-center gap-1.5 rounded-sm text-sm font-semibold outline-none hover:text-foreground/80 focus-visible:ring-2 focus-visible:ring-ring [&::-webkit-details-marker]:hidden">
        <ChevronRight
          className="h-4 w-4 text-muted-foreground transition-transform group-open:rotate-90 motion-reduce:transition-none"
          aria-hidden="true"
        />
        Earlier
        <span className="ml-1 text-xs font-normal tabular-nums text-muted-foreground">
          <span className="sr-only">, </span>
          {files(earlier.length)}
        </span>
      </summary>
      <ul className={cn(tileGrid, 'mt-3')}>{earlier.map(tile)}</ul>
    </details>
  )
}

/** Files too large to add, said once for the last selection. */
function RefusedNote({
  refused,
  maxSize,
}: {
  refused: number
  maxSize: number
}) {
  if (refused <= 0) return null
  return (
    <p role="alert" className="flex items-start gap-2 text-sm text-destructive">
      <AlertCircle className="mt-0.5 h-4 w-4 shrink-0" aria-hidden="true" />
      {refused === 1
        ? `One file is larger than ${formatBytes(maxSize)} and wasn’t added.`
        : `${refused} files are larger than ${formatBytes(maxSize)} and weren’t added.`}
    </p>
  )
}

function DeleteDialog({
  file,
  onClose,
  onDelete,
}: {
  file: TrayFile | null
  onClose: () => void
  onDelete: (file: TrayFile) => void
}) {
  return (
    <AlertDialog
      open={!!file}
      onOpenChange={(open) => {
        if (!open) onClose()
      }}
    >
      <AlertDialogContent>
        <AlertDialogHeader>
          <AlertDialogTitle>
            Delete {file ? textFileName(file) : 'this file'}?
          </AlertDialogTitle>
          <AlertDialogDescription>
            Its link stops working for everyone. This can’t be undone.
          </AlertDialogDescription>
        </AlertDialogHeader>
        <AlertDialogFooter>
          <AlertDialogCancel>Cancel</AlertDialogCancel>
          <AlertDialogAction
            className="bg-destructive text-destructive-foreground hover:bg-destructive/90"
            onClick={() => {
              if (file) onDelete(file)
            }}
          >
            Delete
          </AlertDialogAction>
        </AlertDialogFooter>
      </AlertDialogContent>
    </AlertDialog>
  )
}
