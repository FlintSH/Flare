'use client'

import { useEffect, useRef, useState } from 'react'

export const count = (value: number) =>
  Math.round(value).toLocaleString('en-US')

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
  const reduced = prefersReducedMotion()
  useEffect(() => {
    if (reduced || from.current === target) {
      from.current = target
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
  }, [target, reduced])
  return reduced ? target : shown
}

/** "about 12 minutes", "about 3 hours", or "under a minute". */
export function timeLeft(files: number, perMinute: number) {
  if (
    !Number.isFinite(perMinute) ||
    perMinute <= 0 ||
    !Number.isFinite(files) ||
    files < 0
  )
    return null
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
