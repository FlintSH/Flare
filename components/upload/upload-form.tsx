'use client'

import { useEffect, useMemo, useRef, useState } from 'react'

import { onHandoff, takeHandoff } from '@/lib/client/handoff'
import { apiRequest } from '@/lib/client/request'
import { folderDestination } from '@/lib/library/contract'
import { useRouter, useSearchParams } from '@/lib/router/navigation'
import type { SavedUploadSettings } from '@/lib/uploads/saved-settings'
import type { TrayFile } from '@/lib/uploads/tray'
import { cn } from '@/lib/utils'

import { useToast } from '@/hooks/use-toast'
import { useUploadTray } from '@/hooks/use-upload-tray'

import { batchSummary, queueIsPaused } from './batch-summary'
import { useLinkFormat } from './link-format'
import { UploadOptionsBar } from './options-bar'
import {
  BatchSection,
  ChooseMore,
  DeleteDialog,
  EmptyDropZone,
  RefusedNote,
} from './upload-batch'
import { UploadTips, type UploadTipsShown } from './upload-tips'
import { useDropAnywhere } from './use-drop-anywhere'
import {
  uploadSettings,
  useCopyShortcut,
  useMounted,
  usePasteFiles,
  useTabTitleProgress,
  useTrayActions,
} from './use-upload-form'
import { useUploadIngestion } from './use-upload-ingestion'
import { useUploadOptions } from './use-upload-options'

/**
 * The Upload page. Files and entire folders go up the moment they land, with
 * parallel resumable transfers, pause/resume controls, and virtualized lists
 * for large batches.
 */
export function UploadForm({
  maxSize,
  saved,
  folder,
  tips: initialTips = null,
}: {
  /** Maximum file size in bytes, or null when unlimited. */
  maxSize: number | null
  saved: SavedUploadSettings
  /** The folder a link to Upload names, when it is the account's. */
  folder?: { id: string; name: string } | null
  /** The tips to show while nothing is listed, unless the account hid them. */
  tips?: UploadTipsShown | null
}) {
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
  const {
    tray,
    files: trayFiles,
    batch,
    pause,
    speed: batchSpeed,
    batchRootFolder,
  } = useUploadTray()
  const [format, setFormat] = useLinkFormat()
  const [deleting, setDeleting] = useState<TrayFile | null>(null)
  const [tips, setTips] = useState(initialTips)
  const fileInput = useRef<HTMLInputElement>(null)
  const folderInput = useRef<HTMLInputElement>(null)
  const { toast } = useToast()
  const router = useRouter()

  const savedProfileId = saved.profile?.id ?? null
  const settings = useMemo(
    () => uploadSettings(options, savedProfileId),
    [options, savedProfileId]
  )

  const ingestion = useUploadIngestion({
    tray,
    maxSize,
    settings,
    canCreateFolders: options.can.chooseFolder,
    baseFolderId: options.effective.folderId,
    mounted,
  })

  useEffect(() => {
    const el = folderInput.current
    if (!el) return
    el.setAttribute('webkitdirectory', '')
    el.setAttribute('directory', '')
  }, [])

  // Files handed over by Paste, where they were pasted.
  const { setRefused } = ingestion
  useEffect(() => {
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
  }, [tray, maxSize, setRefused])

  const dragging = useDropAnywhere(ingestion.handleDropSnapshot)
  usePasteFiles(ingestion.addFlatFiles)

  const summary = useMemo(
    () => batchSummary(trayFiles, batch, batchRootFolder),
    [trayFiles, batch, batchRootFolder]
  )
  const isPaused = queueIsPaused(summary, pause)
  useTabTitleProgress(summary.going, isPaused, summary.sent, summary.total)

  const actions = useTrayActions(tray, format)
  const announcement = useCopyShortcut(tray, format, actions.flash)

  const hideTips = async () => {
    const shown = tips
    setTips(null)
    try {
      await apiRequest('/api/profile/tips', {
        method: 'POST',
        body: { hide: 'upload' },
        fallback: 'Try again.',
      })
      router.refresh()
    } catch (failure) {
      if (!mounted.current) return
      setTips(shown)
      toast({
        variant: 'destructive',
        title: 'Couldn’t hide the tips',
        description: failure instanceof Error ? failure.message : 'Try again.',
      })
    }
  }

  const empty = trayFiles.length === 0
  const chooseFiles = () => fileInput.current?.click()
  const chooseFolder = () => folderInput.current?.click()

  return (
    <div className="space-y-6">
      <input
        ref={fileInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          ingestion.addFlatFiles(Array.from(event.target.files ?? []))
          event.target.value = ''
        }}
      />
      <input
        ref={folderInput}
        type="file"
        multiple
        hidden
        onChange={(event) => {
          ingestion.addPickedFolder(event.target.files)
          event.target.value = ''
        }}
      />
      <div
        className={cn(
          'overflow-hidden rounded-xl border bg-background/40 transition-[border-color,box-shadow] motion-reduce:transition-none',
          dragging &&
            'border-primary shadow-[0_0_0_3px_hsl(var(--primary)/0.15)]'
        )}
      >
        {empty ? (
          <EmptyDropZone
            dragging={dragging}
            maxSize={maxSize}
            scanning={ingestion.scanning}
            onCancelScan={ingestion.cancelScan}
            onChooseFiles={chooseFiles}
            onChooseFolder={chooseFolder}
            tips={
              tips && <UploadTips shown={tips} onHide={() => void hideTips()} />
            }
          />
        ) : (
          <ChooseMore
            dragging={dragging}
            scanning={ingestion.scanning}
            onCancelScan={ingestion.cancelScan}
            onChooseFiles={chooseFiles}
            onChooseFolder={chooseFolder}
          />
        )}
        <div className="border-t border-border/60 bg-muted/20 p-2.5 sm:p-3">
          <UploadOptionsBar state={options} passwordId="upload-password" />
        </div>
      </div>

      {!empty && (
        <BatchSection
          summary={summary}
          tray={tray}
          pause={pause}
          speed={batchSpeed}
          settings={settings}
          format={format}
          onFormat={setFormat}
          announcement={announcement}
          canShareOption={options.can.share}
          actions={actions}
          onReleaseHeld={ingestion.releaseHeld}
          onRequestDelete={setDeleting}
        />
      )}
      <RefusedNote
        refused={ingestion.refused}
        unreadable={ingestion.unreadable}
        maxSize={maxSize}
      />
      <DeleteDialog
        file={deleting}
        onClose={() => setDeleting(null)}
        onDelete={(file) => void actions.remove(file)}
      />
    </div>
  )
}
