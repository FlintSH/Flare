'use client'

import { type CSSProperties, useEffect, useState } from 'react'

import { weekdayOfDay } from '@/lib/wrapped/insights'
import {
  KIND_NAMES,
  MONTHS,
  dayLevel,
  formatCount,
  formatHour,
  plural,
} from '@/lib/wrapped/story'
import type { WrappedReport } from '@/lib/wrapped/types'

const delay = (ms: number) =>
  ({ '--wrapped-delay': `${ms}ms` }) as CSSProperties

function reducedMotion() {
  return (
    typeof window !== 'undefined' &&
    window.matchMedia('(prefers-reduced-motion: reduce)').matches
  )
}

/** A number that counts up to `value` once, then stays. */
export function CountUp({
  value,
  duration = 1400,
  startDelay = 0,
}: {
  value: number
  duration?: number
  startDelay?: number
}) {
  const [shown, setShown] = useState(() => (reducedMotion() ? value : 0))
  useEffect(() => {
    if (reducedMotion()) {
      setShown(value)
      return
    }
    let frame = 0
    let begin = 0
    const tick = (time: number) => {
      begin ||= time + startDelay
      const progress = Math.min(1, Math.max(0, (time - begin) / duration))
      setShown(value * (1 - Math.pow(1 - progress, 3)))
      if (progress < 1) frame = requestAnimationFrame(tick)
    }
    frame = requestAnimationFrame(tick)
    return () => cancelAnimationFrame(frame)
  }, [value, duration, startDelay])
  return (
    <>
      <span aria-hidden="true" className="tabular-nums">
        {formatCount(shown)}
      </span>
      <span className="sr-only">{formatCount(value)}</span>
    </>
  )
}

/** The year as a grid of days, a week to a column, Monday on top. */
export function YearGrid({
  year,
  days,
  accent,
}: {
  year: number
  days: number[]
  accent: string
}) {
  const offset = weekdayOfDay(year, 0)
  const columns = Math.ceil((days.length + offset) / 7)
  const cell = 10
  const gap = 2.5
  const width = columns * (cell + gap) - gap
  const top = 14
  const height = top + 7 * (cell + gap) - gap
  const monthStarts = MONTHS.map((_, month) => {
    const day = Math.round(
      (Date.UTC(year, month, 1) - Date.UTC(year, 0, 1)) / 86_400_000
    )
    return Math.floor((day + offset) / 7)
  })
  const active = days.filter((count) => count > 0).length
  return (
    <svg
      viewBox={`0 0 ${width} ${height}`}
      className="h-auto w-full"
      role="img"
      aria-label={`A calendar of ${year}: uploads on ${plural(active, 'day')}.`}
    >
      {monthStarts.map((column, month) => (
        <text
          key={month}
          x={column * (cell + gap)}
          y={9}
          fontSize={8}
          fill="currentColor"
          opacity={0.6}
        >
          {MONTHS[month][0]}
        </text>
      ))}
      {days.map((count, day) => {
        const position = day + offset
        const level = dayLevel(count, days)
        return (
          <rect
            key={day}
            x={Math.floor(position / 7) * (cell + gap)}
            y={top + (position % 7) * (cell + gap)}
            width={cell}
            height={cell}
            rx={2.5}
            fill={count ? accent : 'currentColor'}
            fillOpacity={count ? level : 0.1}
            className="wrapped-fade"
            style={delay(200 + Math.floor(position / 7) * 18)}
          />
        )
      })}
    </svg>
  )
}

/** Uploads by hour as a clock face, midnight at the top. */
export function ClockChart({
  hours,
  peakHour,
  accent,
}: {
  hours: number[]
  peakHour: number
  accent: string
}) {
  const most = Math.max(1, ...hours)
  const size = 300
  const centre = size / 2
  const inner = 54
  const outer = 136
  const labels = [0, 6, 12, 18]
  return (
    <svg
      viewBox={`0 0 ${size} ${size}`}
      className="mx-auto h-auto w-full max-w-[19rem]"
      role="img"
      aria-label={`Uploads by hour. The busiest hour started at ${formatHour(peakHour)}.`}
    >
      <circle
        cx={centre}
        cy={centre}
        r={inner - 6}
        fill="none"
        stroke="currentColor"
        opacity={0.15}
      />
      {hours.map((count, hour) => {
        const angle = ((hour + 0.5) / 24) * Math.PI * 2 - Math.PI / 2
        const length = count ? 8 + (outer - inner - 8) * (count / most) : 3
        const x1 = centre + Math.cos(angle) * inner
        const y1 = centre + Math.sin(angle) * inner
        const x2 = centre + Math.cos(angle) * (inner + length)
        const y2 = centre + Math.sin(angle) * (inner + length)
        return (
          <line
            key={hour}
            x1={x1}
            y1={y1}
            x2={x2}
            y2={y2}
            stroke={hour === peakHour ? accent : 'currentColor'}
            strokeOpacity={hour === peakHour ? 1 : 0.55}
            strokeWidth={11}
            strokeLinecap="round"
            className="wrapped-fade"
            style={delay(250 + hour * 35)}
          />
        )
      })}
      {labels.map((hour) => {
        const angle = (hour / 24) * Math.PI * 2 - Math.PI / 2
        return (
          <text
            key={hour}
            x={centre + Math.cos(angle) * (inner - 22)}
            y={centre + Math.sin(angle) * (inner - 22) + 3.5}
            textAnchor="middle"
            fontSize={10}
            fill="currentColor"
            opacity={0.65}
          >
            {hour === 0
              ? '12a'
              : hour === 12
                ? '12p'
                : hour < 12
                  ? `${hour}a`
                  : `${hour - 12}p`}
          </text>
        )
      })}
    </svg>
  )
}

/** The year's mix of files as bars, biggest first. */
export function MixBars({
  mix,
  accent,
}: {
  mix: WrappedReport['mix']
  accent: string
}) {
  const shown = mix.slice(0, 5)
  const most = Math.max(1, ...shown.map((entry) => entry.uploads))
  return (
    <ul className="space-y-3">
      {shown.map((entry, index) => (
        <li
          key={entry.kind}
          className="wrapped-rise"
          style={delay(500 + index * 120)}
        >
          <div className="mb-1 flex items-baseline justify-between gap-3 text-sm">
            <span className="font-medium first-letter:uppercase">
              {KIND_NAMES[entry.kind].many}
            </span>
            <span className="tabular-nums opacity-75">
              {formatCount(entry.uploads)}
            </span>
          </div>
          <div className="h-2.5 overflow-hidden rounded-full bg-white/10">
            <div
              className="wrapped-grow h-full rounded-full"
              style={{
                width: `${Math.max(3, (entry.uploads / most) * 100)}%`,
                background: index === 0 ? accent : 'rgba(255,255,255,.55)',
                ...delay(650 + index * 120),
              }}
            />
          </div>
        </li>
      ))}
    </ul>
  )
}
