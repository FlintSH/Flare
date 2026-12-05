import { useEffect, useState } from 'react'

import { VideoPlayer } from '@/components/media/video-player'

import { RefusedRequest, apiRequest } from '@/lib/client/request'
import { cn } from '@/lib/utils'

import { ErrorState } from '../components/error-state'
import {
  LoadingState,
  stageMaxHeightClassName,
} from '../components/loading-state'

const LOOKUP_FAILED = 'This video couldn’t be loaded.'

/**
 * `lookupUrl` answers with where the video plays from. `poster` is a frame
 * from the video, shown until it plays; nothing shows if it doesn't load.
 */
export function VideoViewer({
  file,
  lookupUrl,
  src,
  poster,
}: {
  file: { name: string }
  lookupUrl: string
  /** Plays from here without asking `lookupUrl` (the owner's own view). */
  src?: string
  poster?: string
}) {
  // Kept with the address it answers, so a new lookup starts out loading.
  const [answer, setAnswer] = useState<{
    lookupUrl: string
    url?: string
    error?: string
  }>()
  const looked = answer?.lookupUrl === lookupUrl ? answer : {}
  const direct: { url?: string; error?: string } = src ? { url: src } : looked
  const [failedUrl, setFailedUrl] = useState<string>()

  useEffect(() => {
    if (src) return
    const controller = new AbortController()
    apiRequest<{ url?: string }>(lookupUrl, {
      signal: controller.signal,
      fallback: LOOKUP_FAILED,
    }).then(
      ({ url }) => {
        if (!controller.signal.aborted) setAnswer({ lookupUrl, url })
      },
      (error: unknown) => {
        if (!controller.signal.aborted)
          setAnswer({
            lookupUrl,
            error:
              error instanceof RefusedRequest ? error.message : LOOKUP_FAILED,
          })
      }
    )
    return () => controller.abort()
  }, [lookupUrl, src])

  if (direct.error) {
    return <ErrorState error={direct.error} />
  }

  if (!direct.url) {
    return (
      <LoadingState
        message="Loading video…"
        className={cn('aspect-video', stageMaxHeightClassName)}
      />
    )
  }

  if (failedUrl === direct.url) {
    return <ErrorState error="This video couldn’t be played in your browser." />
  }

  return (
    // The player keeps the loading frame's shape until the video reports its
    // own, so a 16:9 video starts without moving the page.
    <VideoPlayer
      src={direct.url}
      name={file.name}
      poster={poster}
      onError={() => setFailedUrl(direct.url)}
      className={stageMaxHeightClassName}
    />
  )
}
