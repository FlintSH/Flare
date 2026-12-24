import { useState } from 'react'

import { AudioPlayer } from '@/components/media/audio-player'

import { ErrorState } from '../components/error-state'

export function AudioViewer({ name, src }: { name: string; src: string }) {
  const [failedSrc, setFailedSrc] = useState<string>()

  if (failedSrc === src)
    return <ErrorState error="Couldn’t play this audio in your browser." />

  return <AudioPlayer src={src} name={name} onError={() => setFailedSrc(src)} />
}
