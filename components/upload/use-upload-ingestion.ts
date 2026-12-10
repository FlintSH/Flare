'use client'

import { type RefObject, useCallback, useEffect, useRef, useState } from 'react'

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
  mounted,
}: {
  tray: UploadTray
  maxSize: number | null
  settings: IngestSettings
  canCreateFolders: boolean
  baseFolderId: string | null
  mounted: RefObject<boolean>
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

  const ingestItems = useCallback(
    (items: readonly DroppedUploadItem[]) => {
      if (!items.length) return
      const current = latestRef.current
      void ingestUploadItems({
        items,
        tray,
        maxSize,
        settings: current.settings,
        canCreateFolders: current.canCreateFolders,
        baseFolderId: current.baseFolderId,
      }).then((result) => {
        if (!mounted.current) return
        setRefused(result.refused)
        if (result.createdFolders) {
          void queryClient.invalidateQueries({
            queryKey: [LIBRARY_LISTS.folders],
          })
        }
        if (result.folderError) {
          toast({
            variant: 'destructive',
            title: 'Uploaded without subfolders',
            description: result.folderError,
          })
        }
      })
    },
    [tray, maxSize, mounted, queryClient, toast]
  )

  const addFlatFiles = useCallback(
    (selected: readonly File[]) => {
      if (!selected.length) return
      setUnreadable(0)
      ingestItems(itemsFromFileList(selected))
    },
    [ingestItems]
  )

  const addPickedFolder = useCallback(
    (files: FileList | null) => {
      if (!files?.length) return
      setUnreadable(0)
      ingestItems(itemsFromFileList(files))
    },
    [ingestItems]
  )

  const handleDropSnapshot = useCallback(
    (snapshot: DropSnapshot) => {
      scanAbort.current?.abort()
      const controller = new AbortController()
      scanAbort.current = controller
      setUnreadable(0)

      let shown = false
      const revealTimer = setTimeout(() => {
        if (!controller.signal.aborted && mounted.current) {
          shown = true
          setScanning({ found: 0 })
        }
      }, 150)

      void readDropSnapshot(snapshot, {
        signal: controller.signal,
        onProgress: (found) => {
          if (shown && !controller.signal.aborted && mounted.current) {
            setScanning({ found })
          }
        },
      })
        .then((result) => {
          clearTimeout(revealTimer)
          if (scanAbort.current === controller) scanAbort.current = null
          if (!mounted.current) return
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
          if (mounted.current) setScanning(null)
        })
    },
    [ingestItems, mounted, toast]
  )

  const cancelScan = useCallback(() => {
    scanAbort.current?.abort()
  }, [])

  const releaseHeld = useCallback(() => {
    const current = latestRef.current
    void releaseHeldUploadItems({
      tray,
      settings: current.settings,
      canCreateFolders: current.canCreateFolders,
      baseFolderId: current.baseFolderId,
    }).then((result) => {
      if (!mounted.current) return
      if (result.createdFolders) {
        void queryClient.invalidateQueries({
          queryKey: [LIBRARY_LISTS.folders],
        })
      }
      if (result.folderError) {
        toast({
          variant: 'destructive',
          title: 'Uploaded without subfolders',
          description: result.folderError,
        })
      }
    })
  }, [tray, mounted, queryClient, toast])

  return {
    refused,
    setRefused,
    unreadable,
    scanning,
    addFlatFiles,
    addPickedFolder,
    handleDropSnapshot,
    cancelScan,
    releaseHeld,
  }
}
