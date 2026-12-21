'use client'

import { useState, useSyncExternalStore } from 'react'

import { Loader2, Pause, Play } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastTitle,
} from '@/components/ui/toast'

import Link from '@/lib/router/link'
import { usePathname } from '@/lib/router/navigation'
import {
  folderScanActivity,
  getUploadActivityControls,
  isTrayActivity,
  uploadActivity,
  uploadDockState,
} from '@/lib/uploads/activity'
import { formatTransfer } from '@/lib/uploads/speed'

/**
 * The upload currently running, from the drop zone or the upload form. Shown
 * beside the latest notification when someone is browsing away from Upload,
 * with quick pause/resume and a link to the full transfer list.
 */
function FolderScanToast({
  found,
  cancel,
}: {
  found: number
  cancel: () => void
}) {
  return (
    <Toast key="folder-scan" open duration={Infinity}>
      <div className="flex min-w-0 flex-1 items-center justify-between gap-3">
        <div className="flex min-w-0 items-center gap-2">
          <Loader2
            className="h-4 w-4 shrink-0 animate-spin text-muted-foreground"
            aria-hidden="true"
          />
          <ToastTitle className="truncate tabular-nums">
            Scanning folder… {found.toLocaleString('en-US')} found
          </ToastTitle>
        </div>
        <Button
          type="button"
          variant="ghost"
          size="sm"
          className="h-7 shrink-0 px-2"
          onClick={cancel}
        >
          Cancel
        </Button>
      </div>
    </Toast>
  )
}

function TrayActivityControls({ paused }: { paused: boolean }) {
  return (
    <div className="flex items-center gap-1">
      <Button
        type="button"
        variant="ghost"
        size="icon"
        className="h-6 w-6"
        aria-label={paused ? 'Resume upload' : 'Pause upload'}
        title={paused ? 'Resume' : 'Pause'}
        onClick={() => {
          const controls = getUploadActivityControls()
          if (paused) controls?.resume()
          else controls?.pause()
        }}
      >
        {paused ? (
          <Play className="h-3.5 w-3.5" aria-hidden="true" />
        ) : (
          <Pause className="h-3.5 w-3.5" aria-hidden="true" />
        )}
      </Button>
      <Link
        href="/dashboard/upload"
        className="rounded px-1.5 py-0.5 text-xs font-medium text-muted-foreground hover:text-foreground"
      >
        View
      </Link>
    </div>
  )
}

function progressHeading(
  paused: boolean,
  batch: { readonly done: number; readonly total: number } | undefined
) {
  if (paused) return 'Upload paused'
  if (batch && batch.total > 1) {
    return `Uploading ${batch.done.toLocaleString('en-US')} of ${batch.total.toLocaleString('en-US')}`
  }
  return 'Uploading…'
}

export function UploadProgress() {
  const { file, uploading, paused, batch } = useSyncExternalStore(
    uploadActivity.subscribe,
    uploadActivity.get,
    uploadActivity.get
  )
  const scan = useSyncExternalStore(
    folderScanActivity.subscribe,
    folderScanActivity.get,
    folderScanActivity.get
  )
  const dockMounted = useSyncExternalStore(
    uploadDockState.subscribe,
    uploadDockState.isMounted,
    uploadDockState.isMounted
  )
  const [closed, setClosed] = useState<number | null>(null)
  const pathname = usePathname()

  if (scan && !dockMounted && pathname !== '/dashboard/upload') {
    return <FolderScanToast found={scan.found} cancel={scan.cancel} />
  }

  if (!file) return null
  const fromTray = isTrayActivity(file.id)
  // The Upload page and the dashboard corner UploadDock render tray uploads directly.
  if (fromTray && (dockMounted || pathname === '/dashboard/upload')) return null
  const open = (uploading || Boolean(paused)) && closed !== file.id
  const multi = Boolean(batch && batch.total > 1)

  return (
    <Toast
      key={file.id}
      open={open}
      onOpenChange={(next) => {
        if (!next) setClosed(file.id)
      }}
      duration={Infinity}
    >
      <div className="grid min-w-0 flex-1 gap-1.5">
        <div className="flex items-center justify-between gap-2 pr-4">
          <ToastTitle>{progressHeading(Boolean(paused), batch)}</ToastTitle>
          {fromTray && <TrayActivityControls paused={Boolean(paused)} />}
        </div>
        <ToastDescription asChild>
          <div className="space-y-2">
            {!multi && (
              <p className="truncate text-sm" title={file.name}>
                {file.name}
              </p>
            )}
            <Progress
              value={file.progress}
              aria-label={`Upload progress for ${file.name}`}
              className="h-2"
            />
            <p className="flex justify-between gap-3 text-xs tabular-nums text-muted-foreground">
              <span>
                {formatTransfer(file.uploaded, file.size, file.speed)}
              </span>
              <span>{file.progress}%</span>
            </p>
          </div>
        </ToastDescription>
      </div>
      <ToastClose />
    </Toast>
  )
}
