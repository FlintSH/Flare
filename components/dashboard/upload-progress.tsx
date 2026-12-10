'use client'

import { useState, useSyncExternalStore } from 'react'

import Link from 'next/link'
import { usePathname } from 'next/navigation'

import { Pause, Play } from 'lucide-react'

import { Button } from '@/components/ui/button'
import { Progress } from '@/components/ui/progress'
import {
  Toast,
  ToastClose,
  ToastDescription,
  ToastTitle,
} from '@/components/ui/toast'

import {
  getUploadActivityControls,
  isTrayActivity,
  uploadActivity,
} from '@/lib/uploads/activity'
import { formatTransfer } from '@/lib/uploads/speed'

/**
 * The upload currently running, from the drop zone or the upload form. Shown
 * beside the latest notification when someone is browsing away from Upload,
 * with quick pause/resume and a link to the full transfer list.
 */
export function UploadProgress() {
  const { file, uploading, paused, batch } = useSyncExternalStore(
    uploadActivity.subscribe,
    uploadActivity.get,
    uploadActivity.get
  )
  const [closed, setClosed] = useState<number | null>(null)
  const pathname = usePathname()
  if (!file) return null
  const fromTray = isTrayActivity(file.id)
  // The Upload page shows its own files' progress in its list.
  if (pathname === '/dashboard/upload' && fromTray) return null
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
          <ToastTitle>
            {paused
              ? 'Upload paused'
              : multi
                ? `Uploading ${batch!.done.toLocaleString()} of ${batch!.total.toLocaleString()}`
                : 'Uploading…'}
          </ToastTitle>
          {fromTray && (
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
          )}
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
