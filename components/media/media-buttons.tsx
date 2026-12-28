import { Volume1, Volume2, VolumeX } from 'lucide-react'

import { cn } from '@/lib/utils'

import { type MediaTone, mediaButtonClassName } from './media-button-style'
import { formatPlaybackRate } from './media-utils'
import type { MediaControls } from './use-media'

export interface MediaControlProps {
  media: MediaControls
  /**
   * `media` sits on the video and is light on dark in both themes; `surface`
   * sits on a card and takes the theme's colours.
   */
  tone: MediaTone
  disabled?: boolean
}

export function MuteButton({ media, tone, disabled }: MediaControlProps) {
  const { muted, volume } = media.state
  const Icon = muted ? VolumeX : volume < 0.5 ? Volume1 : Volume2
  const label = muted ? 'Unmute' : 'Mute'
  return (
    <button
      type="button"
      onClick={media.toggleMute}
      disabled={disabled}
      aria-label={label}
      title={`${label} (M)`}
      className={mediaButtonClassName(tone)}
    >
      <Icon className="h-[18px] w-[18px]" />
    </button>
  )
}

/** Steps through the playback speeds; its face is the current one. */
export function SpeedButton({ media, tone, disabled }: MediaControlProps) {
  const rate = formatPlaybackRate(media.state.rate)
  return (
    <button
      type="button"
      onClick={media.cycleRate}
      disabled={disabled}
      aria-label={`Playback speed ${rate}. Change speed`}
      title="Playback speed"
      className={cn(mediaButtonClassName(tone), 'min-w-11')}
    >
      {rate}
    </button>
  )
}
