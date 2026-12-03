'use client'

import {
  type CSSProperties,
  type MouseEvent,
  type ReactNode,
  useCallback,
  useEffect,
  useId,
  useMemo,
  useRef,
  useState,
} from 'react'

import Link from 'next/link'
import { useRouter } from 'next/navigation'

import { useQuery } from '@tanstack/react-query'
import {
  ChevronLeft,
  ChevronRight,
  Download,
  RotateCcw,
  Share2,
  X,
} from 'lucide-react'
import { createPortal } from 'react-dom'

import { RefusedRequest, apiRequest, retryable } from '@/lib/client/request'
import { hasActivity } from '@/lib/wrapped/story'
import type { WrappedReport } from '@/lib/wrapped/types'

import { CARD_HEIGHT, CARD_WIDTH, drawShareCard } from './share-card'
import { type Slide, type SlideTheme, THEMES, buildSlides } from './slides'
import './wrapped.css'

const PROFILE = '/dashboard/profile'
const delay = (ms: number) =>
  ({ '--wrapped-delay': `${ms}ms` }) as CSSProperties

function browserTimeZone() {
  try {
    return Intl.DateTimeFormat().resolvedOptions().timeZone || 'UTC'
  } catch {
    return 'UTC'
  }
}

const pill =
  'inline-flex min-h-11 items-center justify-center gap-2 rounded-full px-5 text-sm font-semibold transition focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white focus-visible:ring-offset-2 focus-visible:ring-offset-black/40'
const solidPill = `${pill} bg-white text-black hover:bg-white/90`
const quietPill = `${pill} bg-white/10 text-white hover:bg-white/20`

function YearPicker({
  years,
  year,
  onChange,
}: {
  years: number[]
  year: number
  onChange: (year: number) => void
}) {
  const id = useId()
  if (years.length < 2) return null
  return (
    <div className="flex items-center gap-2">
      <label htmlFor={id} className="text-sm text-white/70">
        Year
      </label>
      <select
        id={id}
        value={year}
        onChange={(event) => onChange(Number(event.target.value))}
        className="min-h-11 rounded-full border border-white/20 bg-black/30 px-4 text-sm font-semibold text-white focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white"
      >
        {years.map((option) => (
          <option key={option} value={option} className="bg-neutral-900">
            {option}
          </option>
        ))}
      </select>
    </div>
  )
}

/** The slide's backdrop: its ground and two drifting lights. */
function Backdrop({ theme }: { theme: SlideTheme }) {
  return (
    <div
      aria-hidden="true"
      className="pointer-events-none absolute inset-0 overflow-hidden transition-colors duration-700"
      style={{ background: theme.ground }}
    >
      <div
        className="wrapped-blob absolute -right-1/3 -top-1/4 h-[80%] w-[110%] rounded-full opacity-70 blur-3xl transition-colors duration-700"
        style={{ background: theme.glow }}
      />
      <div
        className="wrapped-blob-slow absolute -bottom-1/3 -left-1/3 h-[70%] w-[100%] rounded-full opacity-35 blur-3xl transition-colors duration-700"
        style={{ background: theme.accent }}
      />
      <div className="absolute inset-0 bg-gradient-to-b from-black/10 via-black/25 to-black/60" />
    </div>
  )
}

function Stage({
  theme,
  children,
}: {
  theme: SlideTheme
  children: ReactNode
}) {
  return (
    <div className="relative h-full w-full overflow-hidden sm:aspect-[9/16] sm:h-[min(92dvh,880px)] sm:w-auto sm:rounded-[2rem] sm:shadow-[0_30px_120px_-20px_rgba(0,0,0,.8)] sm:ring-1 sm:ring-white/10">
      <Backdrop theme={theme} />
      {children}
    </div>
  )
}

function Message({
  theme,
  title,
  children,
}: {
  theme: SlideTheme
  title: ReactNode
  children?: ReactNode
}) {
  return (
    <Stage theme={theme}>
      <div className="relative z-10 flex h-full flex-col justify-center gap-6 px-7 py-16">
        <h1 className="wrapped-pop text-balance text-4xl font-black leading-tight tracking-tight sm:text-5xl">
          {title}
        </h1>
        {children}
      </div>
    </Stage>
  )
}

function SummaryCard({
  report,
  onReplay,
  years,
  onYear,
}: {
  report: WrappedReport
  onReplay: () => void
  years: number[]
  onYear: (year: number) => void
}) {
  const [card, setCard] = useState<{ blob: Blob; url: string } | null>(null)
  const [problem, setProblem] = useState<string | null>(null)
  const [canShare, setCanShare] = useState(false)
  const fileName = `flare-wrapped-${report.year}.png`

  useEffect(() => {
    let url: string | null = null
    let cancelled = false
    drawShareCard(report)
      .then((blob) => {
        if (cancelled) return
        url = URL.createObjectURL(blob)
        setCard({ blob, url })
        const file = new File([blob], fileName, { type: 'image/png' })
        setCanShare(
          typeof navigator.canShare === 'function' &&
            navigator.canShare({ files: [file] })
        )
      })
      .catch((error: unknown) =>
        setProblem(
          error instanceof Error
            ? error.message
            : 'The card could not be drawn.'
        )
      )
    return () => {
      cancelled = true
      if (url) URL.revokeObjectURL(url)
    }
  }, [report, fileName])

  const share = async () => {
    if (!card) return
    try {
      await navigator.share({
        files: [new File([card.blob], fileName, { type: 'image/png' })],
        title: `My ${report.year} on ${report.instance}`,
      })
    } catch {
      // Closing the share sheet is not a failure worth reporting.
    }
  }

  return (
    <>
      <h2 className="wrapped-rise text-3xl font-black tracking-tight">
        That was your {report.year}.
      </h2>
      <div
        className="wrapped-pop mx-auto w-full max-w-[17rem] overflow-hidden rounded-2xl bg-black/30 shadow-2xl ring-1 ring-white/15"
        style={{ aspectRatio: `${CARD_WIDTH} / ${CARD_HEIGHT}`, ...delay(150) }}
      >
        {card ? (
          // A local object URL; next/image has nothing to optimize here.
          <img
            src={card.url}
            alt={`Summary card for ${report.year}`}
            className="h-full w-full"
          />
        ) : (
          <div className="flex h-full items-center justify-center p-6 text-center text-sm text-white/70">
            {problem ?? 'Drawing your card…'}
          </div>
        )}
      </div>
      <div
        className="wrapped-rise flex flex-wrap justify-center gap-2"
        style={delay(300)}
      >
        {card && (
          <a href={card.url} download={fileName} className={solidPill}>
            <Download className="h-4 w-4" aria-hidden="true" />
            Save image
          </a>
        )}
        {card && canShare && (
          <button type="button" onClick={share} className={quietPill}>
            <Share2 className="h-4 w-4" aria-hidden="true" />
            Share
          </button>
        )}
        <button type="button" onClick={onReplay} className={quietPill}>
          <RotateCcw className="h-4 w-4" aria-hidden="true" />
          Watch again
        </button>
      </div>
      <div
        className="wrapped-rise flex flex-wrap items-center justify-center gap-3"
        style={delay(400)}
      >
        <YearPicker years={years} year={report.year} onChange={onYear} />
        <Link href={PROFILE} className={quietPill}>
          Back to profile
        </Link>
      </div>
    </>
  )
}

function Player({
  report,
  onYear,
}: {
  report: WrappedReport
  onYear: (year: number) => void
}) {
  const [index, setIndex] = useState(0)
  const frame = useRef<HTMLDivElement>(null)
  const moved = useRef(false)

  const opening = (
    <>
      <p
        className="wrapped-rise text-sm font-semibold uppercase tracking-[.22em] text-white/70"
        style={delay(0)}
      >
        {report.instance} Wrapped
      </p>
      <h1
        className="wrapped-pop text-balance text-5xl font-black leading-[0.98] tracking-tight sm:text-6xl"
        style={delay(150)}
      >
        {report.name ? `${report.name}, this` : 'This'} was your{' '}
        <span style={{ color: THEMES.night.accent }}>{report.year}</span>.
      </h1>
      {report.partial && (
        <p className="wrapped-rise text-lg text-white/80" style={delay(400)}>
          So far, anyway. Everything here counts up to today.
        </p>
      )}
      <div
        className="wrapped-rise flex flex-wrap items-center gap-3"
        style={delay(600)}
      >
        <button
          type="button"
          className={solidPill}
          onClick={() => {
            // Start goes away with its slide; focus follows to the next one.
            moved.current = true
            setIndex(1)
          }}
        >
          Start
          <ChevronRight className="h-4 w-4" aria-hidden="true" />
        </button>
        <YearPicker years={report.years} year={report.year} onChange={onYear} />
      </div>
    </>
  )

  const slides: Slide[] = useMemo(
    () =>
      buildSlides(
        report,
        opening,
        <SummaryCard
          report={report}
          years={report.years}
          onYear={onYear}
          onReplay={() => setIndex(0)}
        />
      ),
    // The opening and closing only change with the report.
    // eslint-disable-next-line react-hooks/exhaustive-deps
    [report, onYear]
  )
  const last = slides.length - 1
  const slide = slides[Math.min(index, last)]

  const go = useCallback(
    (step: number) => {
      moved.current = true
      setIndex((current) => Math.min(last, Math.max(0, current + step)))
    },
    [last]
  )

  useEffect(() => {
    if (!moved.current) return
    frame.current?.focus({ preventScroll: true })
  }, [index])

  // A new year replaces the whole story, and with it the focused picker.
  useEffect(() => {
    if (document.activeElement === document.body)
      frame.current?.focus({ preventScroll: true })
  }, [])

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (
        event.defaultPrevented ||
        event.altKey ||
        event.ctrlKey ||
        event.metaKey
      )
        return
      const target = event.target as HTMLElement | null
      const control = target?.closest('a,button,select,input,textarea')
      // The year picker keeps its own arrow keys.
      const field = target?.closest('select,input,textarea')
      if (field) return
      if (event.key === 'ArrowRight' || event.key === 'PageDown') {
        event.preventDefault()
        go(1)
      } else if (event.key === 'ArrowLeft' || event.key === 'PageUp') {
        event.preventDefault()
        go(-1)
      } else if ((event.key === ' ' || event.key === 'Enter') && !control) {
        event.preventDefault()
        go(1)
      }
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [go])

  const onTap = (event: MouseEvent<HTMLDivElement>) => {
    const target = event.target as HTMLElement
    if (target.closest('a,button,select,input,label,img')) return
    if (window.getSelection()?.toString()) return
    const box = event.currentTarget.getBoundingClientRect()
    go(event.clientX - box.left < box.width * 0.3 ? -1 : 1)
  }

  return (
    <Stage theme={slide.theme}>
      <div
        className="absolute inset-x-0 top-0 z-20 flex gap-1 px-4 pt-4"
        aria-hidden="true"
      >
        {slides.map((entry, position) => (
          <div
            key={entry.id}
            className="h-1 flex-1 overflow-hidden rounded-full bg-white/25"
          >
            {position <= index && (
              <div
                className={
                  position === index
                    ? 'wrapped-progress-fill h-full bg-white'
                    : 'h-full bg-white'
                }
              />
            )}
          </div>
        ))}
      </div>
      <div
        key={`${report.year}-${slide.id}`}
        ref={frame}
        tabIndex={-1}
        role="group"
        aria-roledescription="slide"
        aria-label={`${slide.label}, ${index + 1} of ${slides.length}`}
        onClick={onTap}
        className="relative z-10 flex h-full cursor-pointer select-none flex-col justify-center gap-5 overflow-y-auto px-7 pb-24 pt-14 outline-none sm:px-9"
      >
        {slide.content}
      </div>
      <div className="absolute inset-x-0 bottom-0 z-20 flex items-center justify-between px-4 pb-4">
        <button
          type="button"
          onClick={() => go(-1)}
          disabled={index === 0}
          aria-label="Previous"
          className="flex h-11 w-11 items-center justify-center rounded-full bg-black/25 text-white backdrop-blur transition hover:bg-black/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:invisible"
        >
          <ChevronLeft className="h-5 w-5" aria-hidden="true" />
        </button>
        <button
          type="button"
          onClick={() => go(1)}
          disabled={index === last}
          aria-label="Next"
          className="flex h-11 w-11 items-center justify-center rounded-full bg-black/25 text-white backdrop-blur transition hover:bg-black/40 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white disabled:invisible"
        >
          <ChevronRight className="h-5 w-5" aria-hidden="true" />
        </button>
      </div>
    </Stage>
  )
}

/**
 * Flare Wrapped, full screen over the dashboard: the signed-in account's
 * year as a story, a slide at a time, ending on a card to save.
 */
export function WrappedStory({ initialYear }: { initialYear: number | null }) {
  const router = useRouter()
  const [year, setYear] = useState(initialYear)
  const [timeZone, setTimeZone] = useState<string | null>(null)

  useEffect(() => setTimeZone(browserTimeZone()), [])

  // The story covers the page: it gets its own layer above the dashboard's
  // header and footer, and the page under it can't be scrolled or reached.
  const [host, setHost] = useState<HTMLElement | null>(null)
  useEffect(() => {
    const layer = document.createElement('div')
    const covered = [...document.body.children].filter(
      (element) => !element.hasAttribute('inert')
    )
    document.body.append(layer)
    for (const element of covered) element.setAttribute('inert', '')
    const { overflow } = document.body.style
    document.body.style.overflow = 'hidden'
    setHost(layer)
    return () => {
      for (const element of covered) element.removeAttribute('inert')
      document.body.style.overflow = overflow
      layer.remove()
    }
  }, [])

  // Esc closes the story from every screen: loading, failed and empty too.
  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape' && !event.defaultPrevented)
        router.push(PROFILE)
    }
    window.addEventListener('keydown', onKey)
    return () => window.removeEventListener('keydown', onKey)
  }, [router])

  const query = useQuery({
    queryKey: ['wrapped', year, timeZone],
    enabled: timeZone !== null,
    staleTime: 5 * 60_000,
    retry: (failures, error) => failures < 2 && retryable(error),
    queryFn: ({ signal }) => {
      const params = new URLSearchParams({ timeZone: timeZone ?? 'UTC' })
      if (year !== null) params.set('year', String(year))
      return apiRequest<WrappedReport>(`/api/profile/wrapped?${params}`, {
        signal,
      })
    },
  })

  // A zone the server's database doesn't know is counted in UTC instead.
  const { error } = query
  useEffect(() => {
    if (
      error instanceof RefusedRequest &&
      error.status === 400 &&
      /time zone/i.test(error.message) &&
      timeZone !== 'UTC'
    )
      setTimeZone('UTC')
  }, [error, timeZone])

  const changeYear = useCallback(
    (next: number) => {
      setYear(next)
      router.replace(`${PROFILE}/wrapped?year=${next}`, { scroll: false })
    },
    [router]
  )

  const report = query.data
  let body: ReactNode
  if (report && hasActivity(report)) {
    body = <Player key={report.year} report={report} onYear={changeYear} />
  } else if (report) {
    body = (
      <Message
        theme={THEMES.night}
        title={`Nothing to unwrap for ${report.year} yet.`}
      >
        <p className="text-lg text-white/80">
          Files you upload and short links you make show up here.
        </p>
        <div className="flex flex-wrap items-center gap-3">
          <YearPicker
            years={report.years}
            year={report.year}
            onChange={changeYear}
          />
          <Link href={PROFILE} className={quietPill}>
            Back to profile
          </Link>
        </div>
      </Message>
    )
  } else if (query.isError) {
    body = (
      <Message theme={THEMES.night} title="Your year didn't load.">
        <p className="text-lg text-white/80">{query.error.message}</p>
        <div className="flex flex-wrap gap-3">
          <button
            type="button"
            className={solidPill}
            onClick={() => query.refetch()}
          >
            Try again
          </button>
          <Link href={PROFILE} className={quietPill}>
            Back to profile
          </Link>
        </div>
      </Message>
    )
  } else {
    body = (
      <Message
        theme={THEMES.ember}
        title={
          <span className="animate-pulse motion-reduce:animate-none">
            Putting your {year ?? 'year'} together…
          </span>
        }
      />
    )
  }

  if (!host || timeZone === null) return null
  return createPortal(
    <div
      className="fixed inset-0 z-[80] flex items-center justify-center bg-[#07040a] text-white"
      aria-label={`${report?.instance ?? 'Flare'} Wrapped`}
      role="region"
    >
      {body}
      <Link
        href={PROFILE}
        aria-label="Close"
        className="absolute right-3 top-8 z-30 flex h-11 w-11 items-center justify-center rounded-full bg-black/30 text-white backdrop-blur transition hover:bg-black/50 focus-visible:outline-none focus-visible:ring-2 focus-visible:ring-white sm:right-6 sm:top-6"
      >
        <X className="h-5 w-5" aria-hidden="true" />
      </Link>
    </div>,
    host
  )
}
