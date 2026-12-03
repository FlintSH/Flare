/**
 * The summary card someone can save or share: a 1080 × 1350 PNG drawn on a
 * canvas, so the preview on the last slide is exactly the file they get. It
 * carries only totals and personas, never file names, words or links.
 */
import { weekdayOfDay } from '@/lib/wrapped/insights'
import {
  ARCHETYPES,
  CLOCK_PERSONAS,
  dayLevel,
  formatCount,
} from '@/lib/wrapped/story'
import type { WrappedReport } from '@/lib/wrapped/types'

export const CARD_WIDTH = 1080
export const CARD_HEIGHT = 1350

function loadImage(src: string) {
  return new Promise<HTMLImageElement | null>((resolve) => {
    const image = new Image()
    image.onload = () => resolve(image)
    image.onerror = () => resolve(null)
    image.src = src
  })
}

function glow(
  context: CanvasRenderingContext2D,
  x: number,
  y: number,
  radius: number,
  colour: string
) {
  const gradient = context.createRadialGradient(x, y, 0, x, y, radius)
  gradient.addColorStop(0, colour)
  gradient.addColorStop(1, 'rgba(0,0,0,0)')
  context.fillStyle = gradient
  context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT)
}

/** Shrinks `text` until it fits `width` at no more than `size` pixels. */
function fit(
  context: CanvasRenderingContext2D,
  text: string,
  weight: number,
  size: number,
  width: number,
  family: string
) {
  let current = size
  do {
    context.font = `${weight} ${current}px ${family}`
    if (context.measureText(text).width <= width) break
    current -= 4
  } while (current > 24)
  return current
}

function ellipsize(
  context: CanvasRenderingContext2D,
  text: string,
  width: number
) {
  if (context.measureText(text).width <= width) return text
  let cut = text
  while (cut.length > 1 && context.measureText(`${cut}…`).width > width)
    cut = cut.slice(0, -1)
  return `${cut.trimEnd()}…`
}

/** The stats the card shows, the strongest four the year has. */
export function cardStats(report: WrappedReport) {
  const { totals } = report
  const stats: { value: string; label: string }[] = []
  if (totals.uploads)
    stats.push({
      value: formatCount(totals.uploads),
      label: totals.uploads === 1 ? 'upload' : 'uploads',
    })
  if (totals.activeDays)
    stats.push({
      value: formatCount(totals.activeDays),
      label: totals.activeDays === 1 ? 'active day' : 'active days',
    })
  if (report.streak && report.streak.days > 1)
    stats.push({ value: formatCount(report.streak.days), label: 'day streak' })
  if (totals.views)
    stats.push({
      value: formatCount(totals.views),
      label: totals.views === 1 ? 'view' : 'views',
    })
  if (totals.links)
    stats.push({
      value: formatCount(totals.linkClicks),
      label: totals.linkClicks === 1 ? 'link click' : 'link clicks',
    })
  if (report.rank)
    stats.push({ value: `Top ${report.rank.top}%`, label: 'on this instance' })
  return stats.slice(0, 4)
}

/** Draws the card and returns it as a PNG. */
export async function drawShareCard(report: WrappedReport): Promise<Blob> {
  const canvas = document.createElement('canvas')
  canvas.width = CARD_WIDTH
  canvas.height = CARD_HEIGHT
  const context = canvas.getContext('2d')
  if (!context) throw new Error('This browser cannot draw the card.')
  const family =
    getComputedStyle(document.body).fontFamily || 'system-ui, sans-serif'
  await document.fonts?.ready

  context.fillStyle = '#0b0305'
  context.fillRect(0, 0, CARD_WIDTH, CARD_HEIGHT)
  glow(context, 980, 120, 760, 'rgba(255, 82, 20, 0.75)')
  glow(context, 120, 1250, 700, 'rgba(255, 195, 1, 0.38)')
  glow(context, 140, 260, 520, 'rgba(124, 58, 237, 0.35)')

  const margin = 88
  const inner = CARD_WIDTH - margin * 2
  // Flare's flame belongs on Flare's own name; a renamed instance gets text.
  const icon = report.instance === 'Flare' ? await loadImage('/icon.svg') : null
  if (icon) context.drawImage(icon, margin, 92, 76, 76)
  context.fillStyle = '#ffffff'
  context.textBaseline = 'alphabetic'
  context.font = `700 34px ${family}`
  context.fillText(
    ellipsize(context, `${report.instance} Wrapped`, inner - 100),
    margin + (icon ? 100 : 0),
    142
  )

  const owner = report.name ? `${report.name}’s` : 'My'
  const title = `${owner} ${report.year}`
  const titleSize = fit(context, title, 900, 128, inner, family)
  context.font = `900 ${titleSize}px ${family}`
  context.fillText(title, margin, 330)

  let y = 430
  if (report.archetype) {
    const archetype = ARCHETYPES[report.archetype].title
    const size = fit(context, archetype, 800, 72, inner, family)
    context.fillStyle = '#ffc301'
    context.font = `800 ${size}px ${family}`
    context.fillText(archetype, margin, y)
    y += 72
  }
  if (report.clock) {
    context.fillStyle = 'rgba(255,255,255,.82)'
    context.font = `600 44px ${family}`
    context.fillText(
      `and a ${CLOCK_PERSONAS[report.clock.persona].title}`,
      margin,
      y
    )
  }

  // The year's days, a week to a column, brighter for busier days.
  const offset = weekdayOfDay(report.year, 0)
  const columns = Math.ceil((report.days.length + offset) / 7)
  const pitch = inner / columns
  const cell = pitch - 3
  report.days.forEach((count, day) => {
    const position = day + offset
    context.fillStyle = count
      ? `rgba(255, 179, 64, ${dayLevel(count, report.days)})`
      : 'rgba(255,255,255,.08)'
    context.beginPath()
    context.roundRect(
      margin + Math.floor(position / 7) * pitch,
      548 + (position % 7) * pitch,
      cell,
      cell,
      3
    )
    context.fill()
  })

  const stats = cardStats(report)
  const cellWidth = (inner - 40) / 2
  stats.forEach((stat, index) => {
    const x = margin + (index % 2) * (cellWidth + 40)
    const top = 740 + Math.floor(index / 2) * 226
    context.fillStyle = 'rgba(255,255,255,.08)'
    context.beginPath()
    context.roundRect(x, top, cellWidth, 196, 36)
    context.fill()
    context.fillStyle = '#ffffff'
    const size = fit(context, stat.value, 900, 92, cellWidth - 72, family)
    context.font = `900 ${size}px ${family}`
    context.fillText(stat.value, x + 36, top + 112)
    context.fillStyle = 'rgba(255,255,255,.72)'
    context.font = `600 34px ${family}`
    context.fillText(stat.label, x + 36, top + 160)
  })

  context.fillStyle = 'rgba(255,255,255,.6)'
  context.font = `500 30px ${family}`
  context.fillText(
    report.partial ? `${report.year} so far` : `${report.year} in review`,
    margin,
    CARD_HEIGHT - 80
  )

  return new Promise((resolve, reject) =>
    canvas.toBlob(
      (blob) =>
        blob
          ? resolve(blob)
          : reject(new Error('The card could not be saved.')),
      'image/png'
    )
  )
}
