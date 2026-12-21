import { useEffect, useEffectEvent, useRef, useState } from 'react'

import { copyText } from '@/lib/client/clipboard'
import { apiRequest } from '@/lib/client/request'
import { useRouter } from '@/lib/router/navigation'
import { expiryLabel, pinnedUploadOptions } from '@/lib/uploads/choices'
import { namePastedFile, pasteBelongsElsewhere } from '@/lib/uploads/clipboard'
import {
  type DropSnapshot,
  captureDropSnapshot,
} from '@/lib/uploads/drop-entries'
import type { IngestSettings } from '@/lib/uploads/ingest'
import { type LinkFormat, formatLink } from '@/lib/uploads/link-formats'
import type { TrayFile, UploadTray } from '@/lib/uploads/tray'

import { useToast } from '@/hooks/use-toast'

import { filesLabel, linksLabel } from './batch-summary'
import { useUploadOptions } from './use-upload-options'

/** Where a field, a selection or an open dialog or menu owns a copy. */
function copyBelongsElsewhere(event: ClipboardEvent) {
  if (pasteBelongsElsewhere(event.target)) return true
  if (pasteBelongsElsewhere(document.activeElement)) return true
  if (
    document.querySelector(
      ':is([role="dialog"], [role="alertdialog"], [role="menu"]):not([data-state="closed"])'
    )
  )
    return true
  const selection = window.getSelection()
  return !!selection && !selection.isCollapsed && !!selection.toString()
}

export const textFileName = (file: TrayFile) => file.result?.name ?? file.name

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
export function uploadSettings(
  options: UploadOptions,
  savedProfileId: string | null
): IngestSettings {
  if (options.problem) return { held: options.problem }
  if (options.pending) return { held: 'Checking the folder…' }
  const { effective, choices, can: allowed, profiles } = options
  const profileId =
    allowed.chooseProfile && choices.profileId === undefined
      ? profiles.data
        ? profiles.data.defaultProfileId
        : savedProfileId
      : choices.profileId
  const selected = options.folders.selected
  return {
    options: pinnedUploadOptions(
      { ...choices, profileId, password: options.options.password ?? '' },
      effective,
      { share: allowed.share, tag: allowed.tag, folder: allowed.chooseFolder }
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
export function useMounted() {
  const mounted = useRef(true)
  useEffect(() => {
    mounted.current = true
    return () => {
      mounted.current = false
    }
  }, [])
  return mounted
}

/** Files or folders dropped anywhere on the page; whether some are being dragged now. */
export function useDropAnywhere(onSnapshot: (snapshot: DropSnapshot) => void) {
  const [dragging, setDragging] = useState(false)
  const handleDrop = useEffectEvent((snapshot: DropSnapshot) =>
    onSnapshot(snapshot)
  )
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
      handleDrop(captureDropSnapshot(event.dataTransfer))
    }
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

/** Upload owns files. Text and links bubble to the dashboard's paste card. */
export function usePasteFiles(add: (selected: readonly File[]) => void) {
  useEffect(() => {
    const paste = (event: ClipboardEvent) => {
      if (event.defaultPrevented || pasteBelongsElsewhere(event.target)) return
      const pasted = Array.from(event.clipboardData?.files ?? [])
      if (!pasted.length) return
      event.preventDefault()
      const now = new Date()
      add(pasted.map((file) => namePastedFile(file, now)))
    }
    document.addEventListener('paste', paste)
    return () => document.removeEventListener('paste', paste)
  }, [add])
}

/** Keeps the browser tab title synced with upload progress or paused state. */
export function useTabTitleProgress(
  going: boolean,
  isPaused: boolean,
  sent: number,
  total: number
) {
  const pct = total > 0 ? Math.min(99, Math.floor((sent / total) * 100)) : 0
  useEffect(() => {
    if ((!going && !isPaused) || !total) return
    const title = document.title
    document.title = isPaused ? `Paused · ${title}` : `${pct}% · ${title}`
    return () => {
      document.title = title
    }
  }, [going, isPaused, pct, total])
}

/** Copying, sharing, deleting and making private, with what each says. */
export function useTrayActions(tray: UploadTray, format: LinkFormat) {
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
      flash(ready.length <= 50 ? ready.map((row) => row.key) : [])
      toast({
        title:
          ready.length === 1 ? 'Copied' : `${linksLabel(ready.length)} copied`,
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
        fallback: 'Try again.',
      })
      tray.remove(file.key)
      router.refresh()
      toast({ title: `Deleted ${textFileName(file)}` })
    } catch (failure) {
      toast({
        variant: 'destructive',
        title: 'Couldn’t delete the file',
        description: failure instanceof Error ? failure.message : 'Try again.',
      })
    }
  }

  const makePrivate = async (rows: readonly TrayFile[]) => {
    const targets = rows.filter(
      (row) => row.result?.id && row.outcome?.visibility === 'PUBLIC'
    )
    let made = 0
    for (const row of targets) {
      try {
        // react-doctor-disable-next-line react-doctor/async-await-in-loop -- one at a time, stopping at the first file that can't be changed
        await apiRequest(`/api/files/${encodeURIComponent(row.result!.id!)}`, {
          method: 'PATCH',
          body: { visibility: 'PRIVATE' },
          fallback: 'Try again.',
        })
        tray.amend(row.key, { visibility: 'PRIVATE' })
        made += 1
      } catch (failure) {
        toast({
          variant: 'destructive',
          title: `Couldn’t make ${textFileName(row)} private`,
          description:
            failure instanceof Error ? failure.message : 'Try again.',
        })
        return
      }
    }
    if (made) {
      router.refresh()
      toast({
        title: made === 1 ? 'Made private' : `${filesLabel(made)} made private`,
        description: 'Public links no longer grant access.',
      })
    }
  }

  return { copied, flash, copy, share, remove, makePrivate }
}

/**
 * Copying with nothing selected (Ctrl/⌘+C, or Edit › Copy) copies the newest
 * batch's links. Returns what it last said, for screen readers.
 */
export function useCopyShortcut(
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
      if (ready.length <= 50) flashRef.current(ready.map((row) => row.key))
      const said =
        ready.length === 1
          ? 'Link copied'
          : `${linksLabel(ready.length)} copied`
      setAnnouncement(said)
      toast({ title: said })
    }
    document.addEventListener('copy', copying)
    return () => document.removeEventListener('copy', copying)
  }, [tray, toast])
  return announcement
}
