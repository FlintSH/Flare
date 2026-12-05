'use client'

import { useEffect, useRef, useState } from 'react'

import { FileText, Film, ImageIcon } from 'lucide-react'

import type { LiveFile, LiveResult, LiveWork } from '@/lib/search/activity'
import { cn } from '@/lib/utils'

export const count = (value: number) => Math.round(value).toLocaleString()

function prefersReducedMotion() {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/**
 * A number that runs to its new value instead of jumping, so a count that
 * changes every second reads as movement. Jumps straight there when the
 * reader asks for less motion.
 */
export function useRunningNumber(target: number) {
  const [shown, setShown] = useState(target)
  const from = useRef(target)
  useEffect(() => {
    if (prefersReducedMotion()) {
      from.current = target
      setShown(target)
      return
    }
    const start = from.current
    const began = performance.now()
    const duration = 700
    let frame = 0
    const step = (time: number) => {
      const progress = Math.min(1, (time - began) / duration)
      const eased = 1 - (1 - progress) ** 3
      const value = start + (target - start) * eased
      from.current = value
      setShown(value)
      if (progress < 1) frame = requestAnimationFrame(step)
    }
    frame = requestAnimationFrame(step)
    return () => cancelAnimationFrame(frame)
  }, [target])
  return shown
}

/** "about 12 minutes", "about 3 hours", or "under a minute". */
export function timeLeft(files: number, perMinute: number) {
  if (perMinute <= 0) return null
  const minutes = files / perMinute
  if (minutes < 1) return 'under a minute'
  if (minutes < 90) {
    const rounded = Math.round(minutes)
    return `about ${rounded} ${rounded === 1 ? 'minute' : 'minutes'}`
  }
  const hours = Math.round(minutes / 60)
  if (hours < 48) return `about ${hours} hours`
  return `about ${Math.round(hours / 24)} days`
}

/** Files finished in each recent span of seconds, as bars. Left out on
 * phones, where the line beside it needs the room. */
export function Throughput({ spans }: { spans: number[] }) {
  const highest = Math.max(1, ...spans)
  return (
    <svg
      viewBox={`0 0 ${spans.length * 4} 20`}
      className="hidden h-5 w-24 shrink-0 text-primary sm:block"
      aria-hidden="true"
    >
      {spans.map((value, index) => {
        const height = value ? Math.max(2, (value / highest) * 20) : 1
        return (
          <rect
            key={index}
            x={index * 4}
            y={20 - height}
            width="3"
            height={height}
            rx="1"
            className="fill-current transition-all duration-700 motion-reduce:transition-none"
            opacity={value ? 0.35 + (0.65 * (index + 1)) / spans.length : 0.2}
          />
        )
      })}
    </svg>
  )
}

function KindIcon({
  kind,
  className,
}: {
  kind: LiveFile['kind']
  className?: string
}) {
  const Icon = kind === 'video' ? Film : kind === 'image' ? ImageIcon : FileText
  return <Icon className={className} aria-hidden="true" />
}

/** The file's kind, with a line sweeping over it while it is read. */
function Kind({
  file,
  size,
  scanning = false,
}: {
  file: LiveFile
  size: 'small' | 'large'
  scanning?: boolean
}) {
  return (
    <div
      className={cn(
        'relative flex shrink-0 items-center justify-center overflow-hidden border bg-muted text-muted-foreground',
        size === 'large' ? 'h-12 w-12 rounded-md' : 'h-8 w-8 rounded-[5px]'
      )}
    >
      <KindIcon
        kind={file.kind}
        className={size === 'large' ? 'h-5 w-5' : 'h-4 w-4'}
      />
      {scanning && (
        <div className="pointer-events-none absolute inset-0 animate-scan motion-reduce:hidden">
          <div className="absolute inset-x-0 bottom-0 h-1/2 bg-gradient-to-b from-transparent to-primary/30" />
          <div className="absolute inset-x-0 bottom-0 h-px bg-primary" />
        </div>
      )}
    </div>
  )
}

function fileLabel(file: LiveFile) {
  if (file.name !== null) return file.name
  return file.kind === 'video'
    ? 'A video'
    : file.kind === 'image'
      ? 'An image'
      : 'A file'
}

function accountLabel(account: NonNullable<LiveFile['account']>) {
  return account.name || account.email || 'Unnamed account'
}

function stageLabel(work: LiveWork) {
  if (work.stage === 'looking') return 'Looking at the picture'
  if (work.stage === 'finding') return 'Finding text'
  if (work.lines === 0) return 'No text'
  return `Reading ${count(work.lines ?? 0)} ${work.lines === 1 ? 'line' : 'lines'}`
}

/** Seconds since a time, updated every second. */
function useSecondsSince(time: string) {
  const [now, setNow] = useState(() => Date.now())
  useEffect(() => {
    const timer = setInterval(() => setNow(Date.now()), 1000)
    return () => clearInterval(timer)
  }, [])
  return Math.max(0, Math.round((now - new Date(time).getTime()) / 1000))
}

/** How long a file has taken, once that is worth saying. */
function Elapsed({ since }: { since: string }) {
  const seconds = useSecondsSince(since)
  if (seconds < 3) return null
  return <span className="tabular-nums">{seconds} s</span>
}

/** The file each worker is on, with what it is doing to it. */
export function NowIndexing({ work }: { work: LiveWork[] }) {
  return (
    <ul className="space-y-2" aria-label="Indexing now">
      {work.map((item) => (
        <li
          key={`${item.id}-${item.startedAt}`}
          className="flex items-center gap-3 rounded-lg border bg-muted/30 p-2.5 duration-300 animate-in fade-in motion-reduce:animate-none"
        >
          <Kind file={item} size="large" scanning />
          <div className="min-w-0 flex-1 space-y-1">
            <p className="truncate text-sm font-medium">{fileLabel(item)}</p>
            {item.account && (
              <p className="truncate text-xs text-muted-foreground">
                {accountLabel(item.account)}
              </p>
            )}
            <p className="flex items-center gap-2 text-sm text-muted-foreground">
              <span className="relative flex h-2 w-2 shrink-0">
                <span className="absolute inline-flex h-full w-full animate-ping rounded-full bg-primary opacity-60 motion-reduce:hidden" />
                <span className="relative inline-flex h-2 w-2 rounded-full bg-primary" />
              </span>
              <span key={item.stage} className="truncate">
                {stageLabel(item)}
              </span>
              <span className="ml-auto shrink-0 text-xs">
                <Elapsed since={item.startedAt} />
              </span>
            </p>
          </div>
        </li>
      ))}
    </ul>
  )
}

function resultSummary(result: LiveResult) {
  if (result.outcome !== 'indexed')
    return result.error ?? 'Could not be indexed'
  const parts: string[] = []
  if (result.lines !== null)
    parts.push(
      result.lines
        ? `${count(result.lines)} ${result.lines === 1 ? 'line' : 'lines'}`
        : 'No text'
    )
  if (result.frames && result.kind === 'video')
    parts.push(`${result.frames} ${result.frames === 1 ? 'still' : 'stills'}`)
  return parts.join(' · ') || 'Indexed'
}

function Ago({ at }: { at: string }) {
  const seconds = useSecondsSince(at)
  if (seconds < 5) return <>now</>
  if (seconds < 60) return <>{seconds} s ago</>
  return <>{Math.floor(seconds / 60)} min ago</>
}

/** The files indexing just finished, newest first, each as it arrives. */
export function JustFinished({ recent }: { recent: LiveResult[] }) {
  return (
    <div className="space-y-1.5">
      <h4 className="text-sm font-medium">Just finished</h4>
      <ul className="divide-y overflow-hidden rounded-md border text-sm">
        {recent.map((result) => (
          <li
            key={`${result.id}-${result.at}`}
            className="flex items-start gap-3 px-3 py-2 duration-500 animate-in fade-in slide-in-from-top-2 motion-reduce:animate-none"
          >
            <Kind file={result} size="small" />
            <div className="min-w-0 flex-1">
              <div className="flex items-baseline gap-3">
                <span className="min-w-0 flex-1 truncate font-medium">
                  {fileLabel(result)}
                </span>
                <span className="shrink-0 text-xs tabular-nums text-muted-foreground">
                  <Ago at={result.at} />
                </span>
              </div>
              <p
                className={cn(
                  'truncate text-muted-foreground',
                  result.outcome !== 'indexed' && 'text-destructive'
                )}
              >
                {result.outcome === 'retrying' && 'Will try again: '}
                {resultSummary(result)}
              </p>
            </div>
          </li>
        ))}
      </ul>
    </div>
  )
}

/**
 * A bar that fills smoothly, with stripes moving along it while work runs.
 */
export function Meter({
  label,
  done,
  total,
  running,
  format = count,
  older = 0,
  children,
}: {
  label: string
  done: number
  total: number
  running: boolean
  format?: (value: number) => string
  /** Files an older model read, shown paler after the done ones. */
  older?: number
  children?: React.ReactNode
}) {
  const shown = useRunningNumber(done)
  const percent = total ? Math.min(100, (done / total) * 100) : 100
  const olderPercent = total
    ? Math.min(100 - percent, (older / total) * 100)
    : 0
  return (
    <div className="space-y-1.5">
      <div className="flex items-baseline justify-between gap-4 text-sm">
        <span>{label}</span>
        <span className="tabular-nums text-muted-foreground">
          {format(shown)} of {format(total)}
        </span>
      </div>
      <div
        role="progressbar"
        aria-label={`${label}: ${format(done)} of ${format(total)}`}
        aria-valuemin={0}
        aria-valuemax={total}
        aria-valuenow={done}
        className="relative flex h-2 w-full overflow-hidden rounded-full bg-primary/20"
      >
        <div
          className={cn(
            'h-full bg-primary transition-[width] duration-700 ease-out motion-reduce:transition-none',
            running &&
              percent < 100 &&
              'bg-stripes bg-[length:1rem_1rem] animate-stripes motion-reduce:animate-none'
          )}
          style={{ width: `${percent}%` }}
        />
        {olderPercent > 0 && (
          <div
            className="h-full bg-primary/45 transition-[width] duration-700 ease-out motion-reduce:transition-none"
            style={{ width: `${olderPercent}%` }}
          />
        )}
      </div>
      {children}
    </div>
  )
}
