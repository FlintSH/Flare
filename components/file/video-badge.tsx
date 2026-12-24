import { Play } from 'lucide-react'

/** Marks a thumbnail as a frame from a video; the picture must be positioned. */
export function VideoBadge() {
  return (
    <span
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 m-auto flex h-11 w-11 items-center justify-center rounded-full bg-black/55 text-white shadow-sm ring-1 ring-white/15 backdrop-blur-sm"
    >
      <Play className="ml-0.5 h-5 w-5 fill-current" />
    </span>
  )
}
