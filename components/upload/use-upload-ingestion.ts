import { useEffect, useRef, useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { LIBRARY_LISTS } from '@/lib/library/changes'
import {
  type DropSnapshot,
  type DroppedUploadItem,
  itemsFromFileList,
  readDropSnapshot,
} from '@/lib/uploads/drop-entries'
import {
  type IngestSettings,
  ingestUploadItems,
  releaseHeldUploadItems,
} from '@/lib/uploads/ingest'
import type { UploadTray } from '@/lib/uploads/tray'

import { useToast } from '@/hooks/use-toast'

/**
 * Coordinates drag-and-drop folder traversal, file/folder picker selection,
 * and atomic VaultFolder creation for the Upload page.
 */
export function useUploadIngestion({
  tray,
  maxSize,
  settings,
  canCreateFolders,
  baseFolderId,
}: {
  tray: UploadTray
  maxSize: number | null
  settings: IngestSettings
  canCreateFolders: boolean
  baseFolderId: string | null
}) {
  const queryClient = useQueryClient()
  const { toast } = useToast()
  const [refused, setRefused] = useState(0)
  const [unreadable, setUnreadable] = useState(0)
  const [scanning, setScanning] = useState<{ found: number } | null>(null)
  const scanAbort = useRef<AbortController | null>(null)

  const latestRef = useRef({ settings, canCreateFolders, baseFolderId })
  useEffect(() => {
    latestRef.current = { settings, canCreateFolders, baseFolderId }
  })

  useEffect(() => {
    return () => {
      scanAbort.current?.abort()
    }
  }, [])

  const report = (result: {
    createdFolders: boolean
    folderError: string | null
  }) => {
    if (result.createdFolders)
      void queryClient.invalidateQueries({ queryKey: [LIBRARY_LISTS.folders] })
    if (result.folderError)
      toast({
        variant: 'destructive',
        title: 'Uploaded without subfolders',
        description: result.folderError,
      })
  }

  const ingestItems = (items: readonly DroppedUploadItem[]) => {
    if (!items.length) return
    void ingestUploadItems({
      items,
      tray,
      maxSize,
      ...latestRef.current,
    }).then((result) => {
      setRefused(result.refused)
      report(result)
    })
  }

  const addFiles = (selected: readonly File[]) => {
    if (!selected.length) return
    setUnreadable(0)
    ingestItems(itemsFromFileList(selected))
  }

  const handleDropSnapshot = (snapshot: DropSnapshot) => {
    scanAbort.current?.abort()
    const controller = new AbortController()
    scanAbort.current = controller
    setUnreadable(0)

    let shown = false
    const revealTimer = setTimeout(() => {
      if (!controller.signal.aborted) {
        shown = true
        setScanning({ found: 0 })
      }
    }, 150)

    void readDropSnapshot(snapshot, {
      signal: controller.signal,
      onProgress: (found) => {
        if (shown && !controller.signal.aborted) setScanning({ found })
      },
    })
      .then((result) => {
        clearTimeout(revealTimer)
        if (scanAbort.current === controller) scanAbort.current = null
        setScanning(null)
        if (controller.signal.aborted) return
        setUnreadable(result.unreadable)
        if (result.items.length) {
          ingestItems(result.items)
        } else if (result.hadFolders) {
          toast({
            title: 'That folder is empty',
            description: 'No files were found inside it.',
          })
        }
      })
      .catch(() => {
        clearTimeout(revealTimer)
        if (scanAbort.current === controller) scanAbort.current = null
        setScanning(null)
      })
  }

  const cancelScan = () => scanAbort.current?.abort()

  const releaseHeld = () => {
    void releaseHeldUploadItems({ tray, ...latestRef.current }).then(report)
  }

  return {
    refused,
    setRefused,
    unreadable,
    scanning,
    addFiles,
    handleDropSnapshot,
    cancelScan,
    releaseHeld,
  }
}
