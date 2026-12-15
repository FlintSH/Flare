import { formatTransfer } from '@/lib/uploads/speed'
import type { TrayFile } from '@/lib/uploads/tray'
import { formatBytes } from '@/lib/utils'

/** The part of a link people tell apart: its last segment. */
export const endingOf = (url: string) => {
  let path = url.replace(/^https?:\/\/[^/]+/, '')
  try {
    path = decodeURI(new URL(url).pathname)
  } catch {
    /* Shown as sent. */
  }
  return path.split('/').filter(Boolean).pop() ?? path
}

export const fileExtension = (name: string) => {
  const dot = name.lastIndexOf('.')
  return dot > 0 && dot < name.length - 1
    ? name
        .slice(dot + 1)
        .toUpperCase()
        .slice(0, 5)
    : null
}

/** Where a file is in being sent. */
export function progressOf({ status, uploaded, size, retrying }: TrayFile) {
  const sending = status === 'sending'
  const paused = status === 'paused'
  return {
    sending,
    paused,
    finishing: sending && !retrying && uploaded >= size,
    going: status === 'waiting' || status === 'held' || sending || paused,
    failed: status === 'failed',
  }
}

/** How far along a file is, in words, before it's in. */
export function progressLine(file: TrayFile) {
  const { sending, paused, finishing } = progressOf(file)
  if (sending && file.retrying) return 'Retrying…'
  if (finishing) return 'Finishing…'
  if (sending) return formatTransfer(file.uploaded, file.size, null)
  if (paused)
    return file.uploaded > 0
      ? `${formatBytes(file.uploaded)} / ${formatBytes(file.size)} · paused`
      : `${formatBytes(file.size)} · paused`
  if (file.status === 'waiting')
    return file.uploaded > 0
      ? `${formatBytes(file.uploaded)} / ${formatBytes(file.size)} · waiting`
      : `${formatBytes(file.size)} · waiting`
  return formatBytes(file.size)
}
