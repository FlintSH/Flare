'use client'

import { useEffect, useState } from 'react'

import type { TrayFile } from '@/lib/uploads/tray'

/**
 * Resolves a lightweight preview URL only while a tile or row is actually
 * mounted: creates an object URL on demand for in-flight images (revoked on
 * unmount so 1,000 dropped images never allocate 1,000 blob URLs at once), and
 * switches to Flare's resized WebP thumbnail once the file is stored.
 */
export function useLazyPreview(
  item: Pick<TrayFile, 'type' | 'result'>,
  liveFile: File | null
): string | undefined {
  const isImage = item.type.startsWith('image/')
  const uploadedId = item.result?.id
  const [blobPreview, setBlobPreview] = useState<{
    file: File
    url: string
  } | null>(null)

  useEffect(() => {
    if (!isImage || uploadedId || !liveFile) return
    const url = URL.createObjectURL(liveFile)
    // eslint-disable-next-line react-hooks/set-state-in-effect -- browser object URL created on mount and revoked in cleanup
    setBlobPreview({ file: liveFile, url })
    return () => {
      URL.revokeObjectURL(url)
    }
  }, [isImage, uploadedId, liveFile])

  if (!isImage) return undefined
  if (uploadedId)
    return `/api/files/${encodeURIComponent(uploadedId)}/thumbnail?w=384`
  return blobPreview && blobPreview.file === liveFile
    ? blobPreview.url
    : undefined
}
