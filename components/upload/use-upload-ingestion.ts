'use client'

import { useCallback, useEffect, useRef, useState } from 'react'

import { useQueryClient } from '@tanstack/react-query'

import { LIBRARY_LISTS } from '@/lib/library/changes'
import {
  type DropSnapshot,
  type DroppedUploadItem,
  createDropScans,
  itemsFromFileList,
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
  const [scans] = useState(() => createDropScans(setScanning))

  const latestRef = useRef({ settings, canCreateFolders, baseFolderId })
  useEffect(() => {
    latestRef.current = { settings, canCreateFolders, baseFolderId }
  })

  useEffect(() => scans.cancel, [scans])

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
        setRefused((count) => count + result.refused)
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
    [tray, maxSize, queryClient, toast]
  )

  const addFlatFiles = useCallback(
    (selected: readonly File[]) => {
      if (!selected.length) return
      setRefused(0)
      setUnreadable(0)
      ingestItems(itemsFromFileList(selected))
    },
    [ingestItems]
  )

  const addPickedFolder = useCallback(
    (files: FileList | null) => {
      if (!files?.length) return
      setRefused(0)
      setUnreadable(0)
      ingestItems(itemsFromFileList(files))
    },
    [ingestItems]
  )

  const handleDropSnapshot = useCallback(
    async (snapshot: DropSnapshot) => {
      setRefused(0)
      setUnreadable(0)
      const result = await scans.read(snapshot)
      if (!result) return
      setUnreadable((count) => count + result.unreadable)
      if (result.items.length) {
        ingestItems(result.items)
      } else if (result.hadFolders) {
        toast({
          title: 'That folder is empty',
          description: 'No files were found inside it.',
        })
      }
    },
    [ingestItems, scans, toast]
  )

  const releaseHeld = useCallback(() => {
    const current = latestRef.current
    void releaseHeldUploadItems({
      tray,
      settings: current.settings,
      canCreateFolders: current.canCreateFolders,
      baseFolderId: current.baseFolderId,
    }).then((result) => {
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
  }, [tray, queryClient, toast])

  return {
    refused,
    setRefused,
    unreadable,
    scanning,
    addFlatFiles,
    addPickedFolder,
    handleDropSnapshot,
    cancelScan: scans.cancel,
    releaseHeld,
  }
}
