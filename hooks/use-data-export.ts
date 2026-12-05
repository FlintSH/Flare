import { useState } from 'react'

import { refusal, sendRequest } from '@/lib/client/request'
import { responseFilename, saveBlobAsFile } from '@/lib/client/save-file'
import { exportUrls, newExportId } from '@/lib/users/export-id'

import { useToast } from './use-toast'

/** The percentage in a progress event, or null for one that isn't readable. */
function readProgress(data: string): number | null {
  try {
    const value: unknown = JSON.parse(data)
    if (value && typeof value === 'object' && 'progress' in value) {
      const { progress } = value
      if (typeof progress === 'number') return progress
    }
  } catch {
    // A malformed event leaves the last percentage on screen.
  }
  return null
}

/** Downloads the archive and saves it, following its progress meanwhile. */
async function exportData(onProgress: (progress: number) => void) {
  const urls = exportUrls(newExportId())
  let events: EventSource | null = null
  try {
    const response = await sendRequest(urls.download)

    if (!response.ok) throw await refusal(response, 'Failed to export data')

    // The export is running once its response arrives, so follow it now.
    events = new EventSource(urls.progress)
    events.onmessage = (event) => {
      const progress = readProgress(event.data)
      if (progress !== null) onProgress(progress)
    }
    // The stream ends when the export does; don't let the browser reopen it.
    events.onerror = () => events?.close()

    const blob = await response.blob()

    if (blob.size === 0) {
      throw new Error('No data received from server')
    }

    saveBlobAsFile(blob, responseFilename(response, 'flare-data-export.zip'))
  } finally {
    events?.close()
  }
}

export function useDataExport() {
  // The percentage of files written into the archive; null when idle.
  const [progress, setProgress] = useState<number | null>(null)
  const { toast } = useToast()

  const handleExport = async () => {
    setProgress(0)
    try {
      await exportData(setProgress)
      toast({
        title: 'Success',
        description: 'Your data has been exported successfully',
        variant: 'default',
      })
    } catch (error) {
      console.error('Export error:', error)
      toast({
        title: 'Error',
        description:
          error instanceof Error ? error.message : 'Failed to export data',
        variant: 'destructive',
      })
    }
    setProgress(null)
  }

  return {
    isExporting: progress !== null,
    progress: progress ?? 0,
    handleExport,
  }
}
