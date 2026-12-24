'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'
import { UploadIcon } from 'lucide-react'

import { DEFAULT_PROFILE_NAME } from '@/lib/client/upload-settings'
import { LIBRARY_LISTS } from '@/lib/library/changes'
import { allows } from '@/lib/permissions/actions'
import { setFolderScanActivity } from '@/lib/uploads/activity'
import { quickUploadOptions, uploadSettingsParts } from '@/lib/uploads/choices'
import {
  type DropSnapshot,
  captureDropSnapshot,
  carriesFiles,
  readDropSnapshot,
} from '@/lib/uploads/drop-entries'
import { ingestUploadItems } from '@/lib/uploads/ingest'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'
import { uploadTray } from '@/lib/uploads/tray'
import { cn, formatBytes } from '@/lib/utils'

import { useFolders } from '@/hooks/use-folders'
import { useFreshDefaults } from '@/hooks/use-fresh-defaults'
import { usePermissions } from '@/hooks/use-permissions'
import { useTags } from '@/hooks/use-tags'
import { useToast } from '@/hooks/use-toast'

import { dropFolder } from './drop-folder'

interface GlobalDropZoneProps {
  maxSize: number | null
  /** What a plain upload gets, said before the drop. */
  saved: SavedUploadSettings | null
}

async function scanGlobalDropSnapshot(
  snapshot: DropSnapshot,
  controller: AbortController,
  scanAbort: React.MutableRefObject<AbortController | null>
) {
  const cancel = () => controller.abort()
  let shown = false
  const revealTimer = setTimeout(() => {
    if (!controller.signal.aborted) {
      shown = true
      setFolderScanActivity({ found: 0, cancel })
    }
  }, 150)

  try {
    return await readDropSnapshot(snapshot, {
      signal: controller.signal,
      onProgress: (found) => {
        if (shown && !controller.signal.aborted) {
          setFolderScanActivity({ found, cancel })
        }
      },
    })
  } finally {
    clearTimeout(revealTimer)
    if (scanAbort.current === controller) {
      scanAbort.current = null
      setFolderScanActivity(null)
    }
  }
}

export function GlobalDropZone({ maxSize, saved }: GlobalDropZoneProps) {
  const { toast } = useToast()
  const { user } = usePermissions()
  const queryClient = useQueryClient()
  const [isDragging, setIsDragging] = useState(false)
  // Whether the overlay has shown at all on this page.
  const [opened, setOpened] = useState(false)
  // Enter and leave fire for every child element; the zone hides when the
  // count is back to zero.
  const dragCount = useRef(0)
  const scanAbort = useRef<AbortController | null>(null)
  const [folderId, setFolderId] = useState<string | null>(null)
  const { read: readDefaults, reading } = useFreshDefaults()

  useEffect(() => {
    return () => {
      if (scanAbort.current) {
        scanAbort.current.abort()
        scanAbort.current = null
        setFolderScanActivity(null)
      }
    }
  }, [])

  const handleDragEnter = useCallback(
    (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      e.stopPropagation()

      if (window.location.pathname.includes('/upload')) return

      readDefaults()
      setFolderId(dropFolder(window.location, user))
      dragCount.current += 1
      setIsDragging(true)
      setOpened(true)
    },
    [user, readDefaults]
  )

  const handleDragLeave = useCallback((e: DragEvent) => {
    if (!carriesFiles(e)) return
    e.preventDefault()
    e.stopPropagation()

    // Leaves on Upload get here too, though their enters aren't counted.
    dragCount.current = Math.max(0, dragCount.current - 1)
    if (dragCount.current === 0) {
      setIsDragging(false)
    }
  }, [])

  const handleDragOver = useCallback((e: DragEvent) => {
    if (!carriesFiles(e)) return
    e.preventDefault()
    e.stopPropagation()
  }, [])

  const handleDrop = useCallback(
    async (e: DragEvent) => {
      if (!carriesFiles(e)) return
      e.preventDefault()
      e.stopPropagation()

      dragCount.current = 0
      setIsDragging(false)

      if (window.location.pathname.includes('/upload')) {
        return
      }

      const snapshot = captureDropSnapshot(e.dataTransfer)
      if (!snapshot.entries.length && !snapshot.files.length) return

      scanAbort.current?.abort()
      const controller = new AbortController()
      scanAbort.current = controller

      const openFolderId = dropFolder(window.location, user)
      const { items, unreadable, hadFolders } = await scanGlobalDropSnapshot(
        snapshot,
        controller,
        scanAbort
      )
      if (controller.signal.aborted) return

      if (items.length === 0) {
        if (hadFolders) {
          toast({
            title: 'That folder is empty',
            description: 'No files were found inside it.',
          })
        }
        return
      }

      const baseFolderId = openFolderId ?? saved?.effective.folderId ?? null
      const result = await ingestUploadItems({
        items,
        tray: uploadTray(),
        maxSize,
        settings: { options: quickUploadOptions(openFolderId) },
        canCreateFolders: allows(user, 'fileIntoFolder'),
        baseFolderId,
      })

      if (result.createdFolders) {
        void queryClient.invalidateQueries({
          queryKey: [LIBRARY_LISTS.folders],
        })
      }
      if (result.folderError) {
        toast({
          title: 'Uploaded without subfolders',
          description: result.folderError,
          variant: 'destructive',
        })
      }
      if (result.refused > 0 && maxSize !== null) {
        toast({
          title: `${result.refused.toLocaleString('en-US')} ${result.refused === 1 ? 'file' : 'files'} over ${formatBytes(maxSize)}`,
          description: 'Those weren’t uploaded.',
          variant: 'destructive',
        })
      }
      if (unreadable > 0) {
        toast({
          title: `${unreadable.toLocaleString('en-US')} ${unreadable === 1 ? 'item' : 'items'} couldn’t be read`,
          description: 'Those were skipped from the dropped folder.',
          variant: 'destructive',
        })
      }
    },
    [maxSize, queryClient, saved, toast, user]
  )

  useEffect(() => {
    document.addEventListener('dragenter', handleDragEnter)
    document.addEventListener('dragleave', handleDragLeave)
    document.addEventListener('dragover', handleDragOver)
    document.addEventListener('drop', handleDrop)

    return () => {
      document.removeEventListener('dragenter', handleDragEnter)
      document.removeEventListener('dragleave', handleDragLeave)
      document.removeEventListener('dragover', handleDragOver)
      document.removeEventListener('drop', handleDrop)
    }
  }, [handleDragEnter, handleDragLeave, handleDragOver, handleDrop])

  return (
    <div
      aria-hidden={!isDragging}
      className={cn(
        'fixed inset-0 z-[100] flex items-center justify-center bg-background/80 p-6 backdrop-blur-sm transition-opacity motion-reduce:transition-none',
        isDragging
          ? 'pointer-events-auto opacity-100'
          : 'pointer-events-none invisible opacity-0'
      )}
    >
      <div className="w-full max-w-2xl rounded-2xl border-2 border-dashed border-primary/50 bg-background/80 p-8 text-center shadow-xl backdrop-blur-xl sm:p-12">
        <UploadIcon
          className="mx-auto mb-6 h-16 w-16 text-primary"
          aria-hidden="true"
        />
        <h2 className="text-2xl font-semibold tracking-tight sm:text-3xl">
          Drop files or folders to upload
        </h2>
        <p className="mt-3 text-muted-foreground">
          {/* From the first drag on, so no page reads the folder list for an
              overlay nobody opened. */}
          {opened && (
            <QuickUploadSummary
              // Claimed only once the defaults read on opening are in.
              saved={reading ? null : saved}
              canShare={allows(user, 'shareFiles')}
              folderId={folderId}
            />
          )}
        </p>
      </div>
    </div>
  )
}

/**
 * What files dropped or pasted here get, in the saved settings' words:
 * "Public · Never expires · into Receipts · blog, wip". `folderId` is the
 * folder open in Files, which they go into instead of the one the settings
 * name. Until the settings are in, only that folder is claimed.
 */
export function QuickUploadSummary({
  saved,
  canShare,
  folderId,
}: {
  saved: SavedUploadSettings | null
  canShare: boolean
  /** The folder open in Files, when files sent from here go into it. */
  folderId: string | null
}) {
  // The folder and tag lists are read only when there is one to name.
  if (folderId || saved?.effective.folderId || saved?.effective.tagIds.length)
    return (
      <NamedSummary saved={saved} canShare={canShare} folderId={folderId} />
    )
  // An empty line keeps its height, so the card doesn't move as it fills.
  if (!saved) return '\u00a0'
  return summaryLine(saved, uploadSettingsParts(saved.effective, { canShare }))
}

/** The line with its folder and tags by name. */
function NamedSummary({
  saved,
  canShare,
  folderId,
}: {
  saved: SavedUploadSettings | null
  canShare: boolean
  folderId: string | null
}) {
  const { folders, loading, error } = useFolders()
  const { tags } = useTags()
  const name = (id: string | null | undefined) =>
    folders.find((folder) => folder.id === id)?.name
  // Only the open folder brings this here before the settings are in.
  if (!saved) return `into ${name(folderId) ?? 'this folder'}`
  const tagName = (id: string) => tags.find((tag) => tag.id === id)?.name
  if (folderId)
    return summaryLine(
      saved,
      uploadSettingsParts(
        { ...saved.effective, folderId },
        { canShare, folderName: name(folderId) ?? 'this folder', tagName }
      )
    )
  // A saved folder that is gone is ignored, as uploads ignore it.
  const savedFolderId = saved.effective.folderId
  const gone = !loading && !error && !name(savedFolderId)
  return summaryLine(
    saved,
    uploadSettingsParts(
      { ...saved.effective, folderId: gone ? null : savedFolderId },
      { canShare, folderName: name(savedFolderId), tagName }
    )
  )
}

/**
 * The parts on one line. A default profile with a name of its own is named
 * last; the Default needs no naming.
 */
function summaryLine(saved: SavedUploadSettings, parts: readonly string[]) {
  return [
    ...parts,
    saved.profile &&
      saved.profile.name !== DEFAULT_PROFILE_NAME &&
      `${saved.profile.name} profile`,
  ]
    .filter(Boolean)
    .join(' · ')
}
