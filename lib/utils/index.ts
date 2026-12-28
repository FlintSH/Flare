import { type ClassValue, clsx } from 'clsx'
import { twMerge } from 'tailwind-merge'

export { formatBytes, bytesToMB, mbToBytes, formatFileSize } from './size'
export { countOf } from './text'

export const cn = (...inputs: ClassValue[]) => twMerge(clsx(inputs))

/** A moment in the viewer's locale ("Dec 9, 2026, 3:04 PM"). */
export const shortDateTime = (value: Date | string) =>
  new Date(value).toLocaleString(undefined, {
    dateStyle: 'medium',
    timeStyle: 'short',
  })

const RELATIVE_UNITS: readonly [number, string][] = [
  [365 * 86400, 'y'],
  [30 * 86400, 'mo'],
  [86400, 'd'],
  [3600, 'h'],
  [60, 'm'],
]

export function getRelativeTime(date: Date): string {
  const seconds = Math.floor((Date.now() - date.getTime()) / 1000)
  for (const [unit, suffix] of RELATIVE_UNITS)
    if (seconds >= unit) return `${Math.floor(seconds / unit)}${suffix} ago`
  return 'just now'
}
