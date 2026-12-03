/**
 * Flare Wrapped: one account's calendar year on this instance, told as a
 * story. The server answers this shape from `GET /api/profile/wrapped`, and
 * the story pages read nothing else. Browser-safe.
 */

/** What a file is, grouped the way a year's mix is told. */
export type WrappedKind =
  'image' | 'video' | 'audio' | 'document' | 'code' | 'archive' | 'other'

/** When in the day someone uploads most, as a name. */
export type ClockPersona =
  | 'night-owl'
  | 'early-bird'
  | 'morning'
  | 'lunch-break'
  | 'afternoon'
  | 'evening'

/** What a year's uploads were mostly made of, as a name. */
export type Archetype =
  | 'screenshotter'
  | 'director'
  | 'sound-engineer'
  | 'scribe'
  | 'archivist'
  | 'packer'
  | 'courier'
  | 'all-rounder'

export interface WrappedFile {
  name: string
  kind: WrappedKind
  /** A local date in the report's time zone, `YYYY-MM-DD`. */
  date: string
}

export interface WrappedHit extends WrappedFile {
  views: number
  downloads: number
}

export interface WrappedReport {
  year: number
  /** The IANA time zone every date and hour here is counted in. */
  timeZone: string
  /** The year is still running: everything counts up to today. */
  partial: boolean
  /** Years this account can look back on, newest first. */
  years: number[]
  name: string | null
  instance: string

  totals: {
    /** Files uploaded in the year, pastes included. */
    uploads: number
    pastes: number
    bytes: number
    /** Days with at least one upload. */
    activeDays: number
    /** Opens of this year's files on their share pages, so far. */
    views: number
    downloads: number
    links: number
    linkClicks: number
    folders: number
    tags: number
  }

  /** Uploads on each day of the year, January 1 first. */
  days: number[]
  /** Uploads by local hour, midnight first. */
  hours: number[]
  /** Uploads by weekday, Monday first. */
  weekdays: number[]
  /** Uploads by month, January first. */
  months: number[]

  clock: {
    persona: ClockPersona
    /** The local hour with the most uploads. */
    peakHour: number
    /** Share of uploads on Saturdays and Sundays, 0 to 1. */
    weekendShare: number
  } | null
  streak: { days: number; start: string; end: string } | null
  busiestDay: { date: string; uploads: number; kind: WrappedKind } | null

  mix: { kind: WrappedKind; uploads: number; bytes: number }[]
  archetype: Archetype | null
  /** The language most pastes and code files were written in. */
  language: { name: string; files: number } | null

  hits: WrappedHit[]
  /** Files of the year nobody has opened or downloaded yet. */
  unopened: number
  biggest: (WrappedFile & { bytes: number }) | null
  first: WrappedFile | null
  last: WrappedFile | null
  /** The tag on the most of this year's files. */
  topTag: { name: string; files: number } | null

  /** Words that kept turning up in the text Flare read from images. */
  words: { word: string; files: number }[]

  links: {
    domains: { domain: string; links: number; clicks: number }[]
    top: { code: string; domain: string; clicks: number } | null
  }

  privacy: {
    /** Files kept private. */
    private: number
    /** Files behind a password. */
    protected: number
    /** Files set to expire. */
    expiring: number
  }

  /**
   * How this year's upload count compares with everyone else's who uploaded
   * on this instance: `top` is the percentage band, such as 5 for the top 5%.
   * Absent with too few people uploading to compare, or outside the top half.
   */
  rank: { top: number } | null
}
