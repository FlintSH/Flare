'use client'

import type { CSSProperties, ReactNode } from 'react'

import { formatBytes } from '@/lib/utils/size'
import {
  ARCHETYPES,
  CLOCK_PERSONAS,
  KIND_NAMES,
  MONTHS,
  cadence,
  elapsedInYear,
  formatCount,
  formatDate,
  formatHour,
  percent,
  plural,
  storageComparison,
} from '@/lib/wrapped/story'
import type { WrappedReport } from '@/lib/wrapped/types'

import { ClockChart, CountUp, MixBars, YearGrid } from './charts'

/** The colours of one slide: a deep ground and two lights. */
export interface SlideTheme {
  ground: string
  glow: string
  accent: string
}

export const THEMES = {
  ember: { ground: '#160401', glow: '#ff5a1f', accent: '#ffc301' },
  flame: { ground: '#1d0310', glow: '#ff2b55', accent: '#ff9a3c' },
  dusk: { ground: '#0e0526', glow: '#7c3aed', accent: '#ff7ab6' },
  tide: { ground: '#021722', glow: '#0891b2', accent: '#67e8f9' },
  gold: { ground: '#170e00', glow: '#f59e0b', accent: '#fde047' },
  grove: { ground: '#02140d', glow: '#059669', accent: '#bef264' },
  night: { ground: '#010610', glow: '#3157d5', accent: '#ff8a3c' },
} satisfies Record<string, SlideTheme>

export interface Slide {
  id: string
  /** What the slide is about, for its progress segment and screen readers. */
  label: string
  theme: SlideTheme
  content: ReactNode
}

const delay = (ms: number) =>
  ({ '--wrapped-delay': `${ms}ms` }) as CSSProperties

function Lead({ children, at = 0 }: { children: ReactNode; at?: number }) {
  return (
    <p
      className="wrapped-rise text-lg font-semibold leading-snug text-white/80 sm:text-xl"
      style={delay(at)}
    >
      {children}
    </p>
  )
}

function Big({
  children,
  at = 150,
  accent,
  size = 'xl',
}: {
  children: ReactNode
  at?: number
  accent?: string
  size?: 'xl' | 'lg'
}) {
  return (
    <h2
      className={
        size === 'xl'
          ? 'wrapped-pop text-balance break-words text-6xl font-black leading-[0.95] tracking-tight sm:text-7xl'
          : 'wrapped-pop text-balance break-words text-4xl font-black leading-[1.02] tracking-tight sm:text-5xl'
      }
      style={{ color: accent, ...delay(at) }}
    >
      {children}
    </h2>
  )
}

function Line({ children, at = 400 }: { children: ReactNode; at?: number }) {
  return (
    <p
      className="wrapped-rise text-pretty text-base leading-relaxed text-white/85 sm:text-lg"
      style={delay(at)}
    >
      {children}
    </p>
  )
}

function Strong({ children, color }: { children: ReactNode; color: string }) {
  return (
    <strong className="font-bold" style={{ color }}>
      {children}
    </strong>
  )
}

/** Every slide a report has something to say on, in story order. */
export function buildSlides(
  report: WrappedReport,
  opening: ReactNode,
  closing: ReactNode
): Slide[] {
  const { totals, year } = report
  const slides: Slide[] = [
    {
      id: 'opening',
      label: 'Your year',
      theme: THEMES.night,
      content: opening,
    },
  ]

  if (totals.uploads > 0) {
    const t = THEMES.ember
    const comparison = storageComparison(totals.bytes)
    slides.push({
      id: 'total',
      label: 'Uploads',
      theme: t,
      content: (
        <>
          <Lead>In {year} you uploaded</Lead>
          <Big accent={t.accent}>
            <CountUp value={totals.uploads} startDelay={300} />
            <span className="mt-2 block text-3xl font-extrabold text-white sm:text-4xl">
              {totals.uploads === 1 ? 'file' : 'files'}
            </span>
          </Big>
          <Line at={700}>
            <Strong color={t.accent}>{formatBytes(totals.bytes)}</Strong> in
            all. {comparison}
          </Line>
          {totals.pastes > 0 && (
            <Line at={900}>
              {totals.pastes === totals.uploads
                ? 'Every one of them was a paste.'
                : `${formatCount(totals.pastes)} of them ${totals.pastes === 1 ? 'was a paste' : 'were pastes'}.`}
            </Line>
          )}
        </>
      ),
    })

    const t2 = THEMES.grove
    const peakMonth = report.months.indexOf(Math.max(...report.months))
    slides.push({
      id: 'calendar',
      label: 'Your calendar',
      theme: t2,
      content: (
        <>
          <Lead>You showed up on</Lead>
          <Big accent={t2.accent} size="lg">
            <CountUp value={totals.activeDays} startDelay={200} />{' '}
            <span className="text-white">
              {totals.activeDays === 1 ? 'day' : 'days'}
            </span>
          </Big>
          <div className="wrapped-fade text-white" style={delay(250)}>
            <YearGrid year={year} days={report.days} accent={t2.accent} />
          </div>
          <div className="space-y-2">
            {report.streak && report.streak.days > 1 && (
              <Line at={900}>
                Longest streak:{' '}
                <Strong color={t2.accent}>
                  {report.streak.days} days in a row
                </Strong>
                , {formatDate(report.streak.start)} to{' '}
                {formatDate(report.streak.end)}.
              </Line>
            )}
            {report.busiestDay && (
              <Line at={1050}>
                Busiest day:{' '}
                <Strong color={t2.accent}>
                  {formatDate(report.busiestDay.date, {
                    weekday: 'long',
                    month: 'long',
                    day: 'numeric',
                  })}
                </Strong>
                , with {formatCount(report.busiestDay.uploads)} uploads, mostly{' '}
                {KIND_NAMES[report.busiestDay.kind].mostly}.
              </Line>
            )}
            {totals.uploads > 1 && (
              <Line at={1200}>{MONTHS[peakMonth]} was your biggest month.</Line>
            )}
          </div>
        </>
      ),
    })
  }

  if (report.clock) {
    const t = THEMES.dusk
    const persona = CLOCK_PERSONAS[report.clock.persona]
    slides.push({
      id: 'clock',
      label: 'Your hours',
      theme: t,
      content: (
        <>
          <Lead>By the clock, you are a</Lead>
          <Big accent={t.accent} size="lg">
            {persona.title}
          </Big>
          <div className="wrapped-fade text-white" style={delay(200)}>
            <ClockChart
              hours={report.hours}
              peakHour={report.clock.peakHour}
              accent={t.accent}
            />
          </div>
          <Line at={1000}>
            {persona.line} Most uploads landed around{' '}
            <Strong color={t.accent}>
              {formatHour(report.clock.peakHour)}
            </Strong>
            .
          </Line>
          {report.clock.weekendShare >= 0.4 && (
            <Line at={1150}>
              {percent(report.clock.weekendShare)} of it happened on weekends.
            </Line>
          )}
        </>
      ),
    })
  }

  if (report.archetype && totals.uploads + totals.links >= 3) {
    const t = THEMES.flame
    const archetype = ARCHETYPES[report.archetype]
    const top = report.mix[0]
    slides.push({
      id: 'mix',
      label: 'Your mix',
      theme: t,
      content: (
        <>
          <Lead>
            {top && report.archetype !== 'courier'
              ? `Your year was mostly ${KIND_NAMES[top.kind].mostly}. That makes you`
              : 'That makes you'}
          </Lead>
          <Big accent={t.accent} size="lg">
            {archetype.title}
          </Big>
          <Line at={350}>{archetype.line}</Line>
          {report.mix.length > 1 && (
            <MixBars mix={report.mix} accent={t.accent} />
          )}
          {report.language && (
            <Line at={1200}>
              Your code and pastes were mostly{' '}
              <Strong color={t.accent}>{report.language.name}</Strong>.
            </Line>
          )}
        </>
      ),
    })
  }

  if (report.hits.length > 0) {
    const t = THEMES.gold
    const [hit, ...rest] = report.hits
    const every = cadence(totals.views, elapsedInYear(report))
    slides.push({
      id: 'hits',
      label: 'Your hits',
      theme: t,
      content: (
        <>
          <Lead>Your most-opened file</Lead>
          <Big accent={t.accent} size="lg">
            <span className="line-clamp-3 [overflow-wrap:anywhere]">
              {hit.name}
            </span>
          </Big>
          <Line at={450}>
            <Strong color={t.accent}>{plural(hit.views, 'view')}</Strong>
            {hit.downloads > 0 && <> and {plural(hit.downloads, 'download')}</>}
            , since {formatDate(hit.date)}.
          </Line>
          {rest.length > 0 && (
            <ol className="space-y-1.5 text-sm text-white/80">
              {rest.map((file, index) => (
                <li
                  key={`${file.name}-${index}`}
                  className="wrapped-rise flex items-baseline gap-3"
                  style={delay(700 + index * 120)}
                >
                  <span className="tabular-nums text-white/60">
                    {index + 2}
                  </span>
                  <span className="min-w-0 flex-1 truncate">{file.name}</span>
                  <span className="shrink-0 tabular-nums">
                    {plural(file.views, 'view')}
                  </span>
                </li>
              ))}
            </ol>
          )}
          {every && (
            <Line at={1000}>
              This year&apos;s files were opened{' '}
              <Strong color={t.accent}>{plural(totals.views, 'time')}</Strong>,
              about once {every}.
            </Line>
          )}
          {report.unopened > 0 && (
            <Line at={1150}>
              {report.unopened === 1
                ? 'One file is still waiting for its first visitor.'
                : `${formatCount(report.unopened)} files are still waiting for their first visitor.`}
            </Line>
          )}
        </>
      ),
    })
  }

  if (report.words.length >= 3) {
    const t = THEMES.tide
    const [first] = report.words
    const most = first.files
    slides.push({
      id: 'words',
      label: 'Your words',
      theme: t,
      content: (
        <>
          <Lead>
            Flare read the text in your images. These words kept coming up.
          </Lead>
          <ul className="flex flex-wrap items-baseline gap-x-4 gap-y-2">
            {report.words.map((entry, index) => (
              <li
                key={entry.word}
                className="wrapped-pop font-black tracking-tight"
                style={{
                  fontSize: `${1.25 + 1.6 * (entry.files / most)}rem`,
                  color: index === 0 ? t.accent : 'white',
                  opacity: index === 0 ? 1 : 0.55 + 0.45 * (entry.files / most),
                  ...delay(200 + index * 110),
                }}
              >
                {entry.word}
              </li>
            ))}
          </ul>
          <Line at={1200}>
            <Strong color={t.accent}>&ldquo;{first.word}&rdquo;</Strong> turned
            up in {plural(first.files, 'image')}.
          </Line>
        </>
      ),
    })
  }

  if (totals.links > 0) {
    // Words, when shown, already used the tide colours just before.
    const t = report.words.length >= 3 ? THEMES.grove : THEMES.tide
    const [domain] = report.links.domains
    slides.push({
      id: 'links',
      label: 'Your links',
      theme: t,
      content: (
        <>
          <Lead>
            You made {plural(totals.links, 'short link')}. They were clicked
          </Lead>
          <Big accent={t.accent}>
            <CountUp value={totals.linkClicks} startDelay={250} />
            <span className="mt-2 block text-3xl font-extrabold text-white sm:text-4xl">
              {totals.linkClicks === 1 ? 'time' : 'times'}
            </span>
          </Big>
          {domain && (
            <Line at={700}>
              Your favourite destination was{' '}
              <Strong color={t.accent}>{domain.domain}</Strong>, with{' '}
              {plural(domain.links, 'link')}.
            </Line>
          )}
          {report.links.top && (
            <Line at={850}>
              <span className="font-mono">/{report.links.top.code}</span>{' '}
              {report.links.top.domain && <>to {report.links.top.domain} </>}
              was your most-clicked link, at{' '}
              {plural(report.links.top.clicks, 'click')}.
            </Line>
          )}
        </>
      ),
    })
  }

  const { privacy } = report
  if (privacy.private + privacy.protected + privacy.expiring > 0) {
    const t = THEMES.night
    const rows = [
      [privacy.private, 'kept private'],
      [privacy.protected, 'behind a password'],
      [privacy.expiring, 'set to vanish'],
    ] as const
    slides.push({
      id: 'privacy',
      label: 'Kept close',
      theme: t,
      content: (
        <>
          <Lead>Not everything was for everyone.</Lead>
          <ul className="space-y-4">
            {rows
              .filter(([count]) => count > 0)
              .map(([count, words], index) => (
                <li
                  key={words}
                  className="wrapped-rise"
                  style={delay(200 + index * 180)}
                >
                  <span
                    className="block text-5xl font-black tracking-tight"
                    style={{ color: index === 0 ? t.accent : 'white' }}
                  >
                    {formatCount(count)}
                  </span>
                  <span className="text-lg text-white/80">
                    {count === 1 ? 'file' : 'files'} {words}
                  </span>
                </li>
              ))}
          </ul>
        </>
      ),
    })
  }

  if (report.first) {
    const t = THEMES.flame
    const { first, last, biggest } = report
    slides.push({
      id: 'bookends',
      label: 'Start to finish',
      theme: t,
      content: (
        <>
          <Lead>Your year, start to finish</Lead>
          <dl className="space-y-5">
            <div className="wrapped-rise" style={delay(200)}>
              <dt className="text-sm font-semibold uppercase tracking-[.18em] text-white/65">
                First, {formatDate(first.date)}
              </dt>
              <dd className="mt-1 break-words text-2xl font-extrabold [overflow-wrap:anywhere]">
                {first.name}
              </dd>
            </div>
            {last && (last.name !== first.name || last.date !== first.date) && (
              <div className="wrapped-rise" style={delay(400)}>
                <dt className="text-sm font-semibold uppercase tracking-[.18em] text-white/65">
                  {report.partial ? 'Latest' : 'Last'}, {formatDate(last.date)}
                </dt>
                <dd className="mt-1 break-words text-2xl font-extrabold [overflow-wrap:anywhere]">
                  {last.name}
                </dd>
              </div>
            )}
            {biggest && (
              <div className="wrapped-rise" style={delay(600)}>
                <dt className="text-sm font-semibold uppercase tracking-[.18em] text-white/65">
                  Biggest, {formatBytes(biggest.bytes)}
                </dt>
                <dd
                  className="mt-1 break-words text-2xl font-extrabold [overflow-wrap:anywhere]"
                  style={{ color: t.accent }}
                >
                  {biggest.name}
                </dd>
              </div>
            )}
          </dl>
          {(totals.folders > 0 || totals.tags > 0 || report.topTag) && (
            <Line at={850}>
              {[
                totals.folders > 0 && `${plural(totals.folders, 'new folder')}`,
                totals.tags > 0 && `${plural(totals.tags, 'new tag')}`,
              ]
                .filter(Boolean)
                .join(' and ')}
              {(totals.folders > 0 || totals.tags > 0) && '. '}
              {report.topTag && (
                <>
                  Your go-to tag was{' '}
                  <Strong color={t.accent}>{report.topTag.name}</Strong>, on{' '}
                  {plural(report.topTag.files, 'file')}.
                </>
              )}
            </Line>
          )}
        </>
      ),
    })
  }

  if (report.rank) {
    const t = THEMES.gold
    slides.push({
      id: 'rank',
      label: 'Where you rank',
      theme: t,
      content: (
        <>
          <Lead>
            Of everyone uploading on {report.instance} this year, you were in
            the
          </Lead>
          <Big accent={t.accent}>Top {report.rank.top}%</Big>
          <Line at={500}>
            Ranked by number of uploads. Nobody else sees where you placed.
          </Line>
        </>
      ),
    })
  }

  slides.push({
    id: 'summary',
    label: 'Your summary',
    theme: THEMES.night,
    content: closing,
  })
  return slides
}
