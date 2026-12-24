import { useState } from 'react'

import { VideoPlayer } from '@/components/media/video-player'

import { ErrorState } from '../components/error-state'
import { stageMaxHeightClassName } from '../components/loading-state'

/** `poster` is a frame from the video, shown until it plays. */
export function VideoViewer({
  name,
  src,
  poster,
}: {
  name: string
  src: string
  poster: string
}) {
  const [failedSrc, setFailedSrc] = useState<string>()

  if (failedSrc === src)
    return <ErrorState error="Couldn’t play this video in your browser." />

  return (
    <VideoPlayer
      src={src}
      name={name}
      poster={poster}
      onError={() => setFailedSrc(src)}
      className={stageMaxHeightClassName}
    />
  )
}
