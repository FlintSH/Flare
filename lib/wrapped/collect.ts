/**
 * Reads one account's calendar year for Flare Wrapped. Every count is the
 * database's, grouped in the account's own time zone so a late-night upload
 * lands on the evening it was made. Only what Flare still holds counts:
 * deleted files and links are gone from the year too.
 */
import { Prisma } from '@prisma/client'

import { getConfig } from '@/lib/config'
import { prisma } from '@/lib/database/prisma'
import { languageFromFilename, languageName } from '@/lib/files/file-kind'
import { mbToBytes } from '@/lib/utils/size'

import {
  archetype,
  clockPersona,
  dayOfDate,
  daysInYear,
  linkDomain,
  longestStreak,
  rankBand,
  topWords,
  weekdayOfDay,
  wrappedKind,
} from './insights'
import type { WrappedKind, WrappedReport } from './types'

/** Images whose read text is searched for words; the newest come first. */
const WORD_SOURCE_LIMIT = 1500
const WORD_SOURCE_CHARS = 4000
/** Short links read for their destinations. */
const LINK_LIMIT = 20_000

/** Whether PostgreSQL and the runtime both know `timeZone` by this name. */
export async function knownTimeZone(timeZone: string) {
  try {
    new Intl.DateTimeFormat('en-US', { timeZone })
  } catch {
    return false
  }
  const rows = await prisma.$queryRaw<{ found: boolean }[]>`
    SELECT EXISTS (SELECT 1 FROM pg_timezone_names WHERE name = ${timeZone}) AS found`
  return rows[0]?.found === true
}

function localParts(date: Date, timeZone: string) {
  const parts = new Intl.DateTimeFormat('en-CA', {
    timeZone,
    year: 'numeric',
    month: '2-digit',
    day: '2-digit',
  }).formatToParts(date)
  const part = (type: string) =>
    parts.find((entry) => entry.type === type)?.value ?? ''
  return {
    year: Number(part('year')),
    month: Number(part('month')),
    date: `${part('year')}-${part('month')}-${part('day')}`,
  }
}

/** The years an account can look back on, newest first, in `timeZone`. */
export async function wrappedYears(
  userId: string,
  timeZone: string,
  now = new Date()
) {
  const [user, first] = await Promise.all([
    prisma.user.findUnique({
      where: { id: userId },
      select: { createdAt: true },
    }),
    prisma.file.findFirst({
      where: { userId },
      orderBy: { uploadedAt: 'asc' },
      select: { uploadedAt: true },
    }),
  ])
  const current = localParts(now, timeZone).year
  const starts = [user?.createdAt, first?.uploadedAt]
    .filter((date): date is Date => date instanceof Date)
    .map((date) => localParts(date, timeZone).year)
  const earliest = Math.min(current, ...starts)
  const years: number[] = []
  for (let year = current; year >= earliest; year--) years.push(year)
  return { years, today: localParts(now, timeZone) }
}

type Grouped = {
  mimeType: string
  extension: string | null
  isPaste: boolean
  uploads: number
  megabytes: number
}

/**
 * A group's kind. A paste is stored as plain text whatever it holds, so one
 * whose name gives it a language counts as code.
 */
function rowKind(row: Grouped): WrappedKind {
  const name = row.extension ? `file.${row.extension}` : ''
  if (row.isPaste && name && languageFromFilename(name) !== 'text')
    return 'code'
  return wrappedKind(name, row.mimeType)
}

function sortMix(
  rows: readonly Grouped[]
): { kind: WrappedKind; uploads: number; bytes: number }[] {
  const mix = new Map<WrappedKind, { uploads: number; bytes: number }>()
  for (const row of rows) {
    const kind = rowKind(row)
    const entry = mix.get(kind) ?? { uploads: 0, bytes: 0 }
    entry.uploads += row.uploads
    entry.bytes += mbToBytes(row.megabytes)
    mix.set(kind, entry)
  }
  return [...mix]
    .map(([kind, entry]) => ({ kind, ...entry }))
    .sort((a, b) => b.uploads - a.uploads || b.bytes - a.bytes)
}

/**
 * Everything Wrapped tells about `userId`'s `year`, counted in `timeZone`,
 * which the caller has checked with `knownTimeZone`.
 */
export async function collectWrapped(
  userId: string,
  year: number,
  timeZone: string,
  now = new Date()
): Promise<WrappedReport> {
  const [bounds] = await prisma.$queryRaw<{ start: Date; end: Date }[]>`
    SELECT make_timestamptz(${year}::int, 1, 1, 0, 0, 0, ${timeZone}::text) AS "start",
           make_timestamptz(${year + 1}::int, 1, 1, 0, 0, 0, ${timeZone}::text) AS "end"`
  const { start, end } = bounds
  const range = { gte: start, lt: end }
  // "uploadedAt" holds UTC without a zone; this reads it as the local time.
  const local = Prisma.sql`(("uploadedAt" AT TIME ZONE 'UTC') AT TIME ZONE ${timeZone}::text)`
  // The bounds stay SQL, so the session's own zone never converts them.
  const since = Prisma.sql`(make_timestamptz(${year}::int, 1, 1, 0, 0, 0, ${timeZone}::text) AT TIME ZONE 'UTC')`
  const until = Prisma.sql`(make_timestamptz(${year + 1}::int, 1, 1, 0, 0, 0, ${timeZone}::text) AT TIME ZONE 'UTC')`
  const inYear = Prisma.sql`"userId" = ${userId} AND "uploadedAt" >= ${since} AND "uploadedAt" < ${until}`
  const extension = Prisma.sql`lower(substring("name" from '\\.([A-Za-z0-9+]{1,12})$'))`

  const [
    user,
    config,
    { years },
    activity,
    groups,
    totals,
    hits,
    biggest,
    edges,
    wordSources,
    topTag,
    links,
    linkTotals,
    counts,
    folders,
    tags,
  ] = await Promise.all([
    prisma.user.findUnique({ where: { id: userId }, select: { name: true } }),
    getConfig(),
    wrappedYears(userId, timeZone, now),
    prisma.$queryRaw<{ day: string; hour: number; uploads: number }[]>`
      SELECT to_char(${local}, 'YYYY-MM-DD') AS "day",
             extract(hour FROM ${local})::int AS "hour",
             count(*)::int AS "uploads"
      FROM "File" WHERE ${inYear}
      GROUP BY 1, 2`,
    prisma.$queryRaw<Grouped[]>`
      SELECT "mimeType", ${extension} AS "extension", "isPaste",
             count(*)::int AS "uploads", sum("size")::float8 AS "megabytes"
      FROM "File" WHERE ${inYear}
      GROUP BY 1, 2, 3`,
    prisma.$queryRaw<
      {
        views: number
        downloads: number
        unopened: number
        private: number
        protected: number
        expiring: number
      }[]
    >`
      SELECT coalesce(sum("views"), 0)::float8 AS "views",
             coalesce(sum("downloads"), 0)::float8 AS "downloads",
             count(*) FILTER (WHERE "views" = 0 AND "downloads" = 0)::int AS "unopened",
             count(*) FILTER (WHERE "visibility" = 'PRIVATE')::int AS "private",
             count(*) FILTER (WHERE "password" IS NOT NULL)::int AS "protected",
             count(*) FILTER (WHERE "uploadOptions"->>'expiresAt' IS NOT NULL)::int AS "expiring"
      FROM "File" WHERE ${inYear}`,
    prisma.file.findMany({
      where: {
        userId,
        uploadedAt: range,
        OR: [{ views: { gt: 0 } }, { downloads: { gt: 0 } }],
      },
      orderBy: [
        { views: 'desc' },
        { downloads: 'desc' },
        { uploadedAt: 'asc' },
      ],
      take: 3,
      select: {
        name: true,
        mimeType: true,
        uploadedAt: true,
        views: true,
        downloads: true,
      },
    }),
    prisma.file.findFirst({
      where: { userId, uploadedAt: range },
      orderBy: [{ size: 'desc' }, { uploadedAt: 'asc' }],
      select: { name: true, mimeType: true, uploadedAt: true, size: true },
    }),
    Promise.all(
      (['asc', 'desc'] as const).map((order) =>
        prisma.file.findFirst({
          where: { userId, uploadedAt: range },
          orderBy: [{ uploadedAt: order }, { id: order }],
          select: { name: true, mimeType: true, uploadedAt: true },
        })
      )
    ),
    prisma.$queryRaw<{ text: string }[]>`
      SELECT left("ocrText", ${WORD_SOURCE_CHARS}::int) AS "text"
      FROM "File"
      WHERE ${inYear} AND "ocrText" IS NOT NULL AND "ocrText" <> ''
      ORDER BY "uploadedAt" DESC
      LIMIT ${WORD_SOURCE_LIMIT}::int`,
    prisma.$queryRaw<{ name: string; files: number }[]>`
      SELECT t."name", count(*)::int AS "files"
      FROM "VaultFileTag" ft
      JOIN "VaultTag" t ON t."id" = ft."tagId"
      JOIN "File" f ON f."id" = ft."fileId"
      WHERE f."userId" = ${userId} AND f."uploadedAt" >= ${since}
        AND f."uploadedAt" < ${until} AND ft."excluded" = false
      GROUP BY t."id", t."name"
      ORDER BY "files" DESC, t."name" ASC
      LIMIT 1`,
    prisma.shortenedUrl.findMany({
      where: { userId, createdAt: range },
      orderBy: { clicks: 'desc' },
      take: LINK_LIMIT,
      select: { shortCode: true, targetUrl: true, clicks: true },
    }),
    // The totals count every link; the limit is only for destinations.
    prisma.shortenedUrl.aggregate({
      where: { userId, createdAt: range },
      _count: { _all: true },
      _sum: { clicks: true },
    }),
    // Everyone's upload count for the year, for where this account places.
    prisma.$queryRaw<{ uploads: number }[]>`
      SELECT count(*)::int AS "uploads" FROM "File"
      WHERE "uploadedAt" >= ${since} AND "uploadedAt" < ${until}
      GROUP BY "userId"`,
    prisma.vaultFolder.count({ where: { userId, createdAt: range } }),
    prisma.vaultTag.count({ where: { userId, createdAt: range } }),
  ])

  const length = daysInYear(year)
  const days = Array<number>(length).fill(0)
  const hours = Array<number>(24).fill(0)
  const weekdays = Array<number>(7).fill(0)
  const months = Array<number>(12).fill(0)
  for (const row of activity) {
    const day = dayOfDate(year, row.day)
    if (day < 0 || day >= length) continue
    days[day] += row.uploads
    hours[row.hour] += row.uploads
    weekdays[weekdayOfDay(year, day)] += row.uploads
    months[Number(row.day.slice(5, 7)) - 1] += row.uploads
  }
  const uploads = days.reduce((sum, count) => sum + count, 0)
  const mix = sortMix(groups)
  const pastes = groups
    .filter((row) => row.isPaste)
    .reduce((sum, row) => sum + row.uploads, 0)

  // The language of pastes and code files, by the extension each was saved with.
  const languages = new Map<string, number>()
  for (const row of groups) {
    if (!row.extension) continue
    if (rowKind(row) !== 'code') continue
    const language = languageFromFilename(`file.${row.extension}`)
    if (language === 'text') continue
    const name = languageName(language)
    languages.set(name, (languages.get(name) ?? 0) + row.uploads)
  }
  const [language] = [...languages].sort((a, b) => b[1] - a[1])

  let busiestDay: WrappedReport['busiestDay'] = null
  const most = Math.max(0, ...days)
  if (most >= 2) {
    const date = new Date(
      Date.UTC(year, 0, 1) + days.indexOf(most) * 86_400_000
    )
      .toISOString()
      .slice(0, 10)
    const dayGroups = await prisma.$queryRaw<Grouped[]>`
      SELECT "mimeType", ${extension} AS "extension", "isPaste",
             count(*)::int AS "uploads", sum("size")::float8 AS "megabytes"
      FROM "File" WHERE ${inYear} AND to_char(${local}, 'YYYY-MM-DD') = ${date}
      GROUP BY 1, 2, 3`
    busiestDay = {
      date,
      uploads: most,
      kind: sortMix(dayGroups)[0]?.kind ?? 'other',
    }
  }

  const domains = new Map<string, { links: number; clicks: number }>()
  const linkCount = linkTotals._count._all
  const linkClicks = linkTotals._sum.clicks ?? 0
  for (const link of links) {
    const domain = linkDomain(link.targetUrl)
    if (!domain) continue
    const entry = domains.get(domain) ?? { links: 0, clicks: 0 }
    entry.links += 1
    entry.clicks += link.clicks
    domains.set(domain, entry)
  }
  const topLink = links.find((link) => link.clicks > 0)

  const fileOf = (file: {
    name: string
    mimeType: string
    uploadedAt: Date
  }) => ({
    name: file.name,
    kind: wrappedKind(file.name, file.mimeType),
    date: localParts(file.uploadedAt, timeZone).date,
  })
  const [first, last] = edges
  const totalRow = totals[0]
  const clock = clockPersona(hours)
  const weekend = weekdays[5] + weekdays[6]
  const today = localParts(now, timeZone)

  return {
    year,
    timeZone,
    partial: today.year === year,
    years,
    name: user?.name?.trim() || null,
    instance: config.settings.customization.published.brand.name,
    totals: {
      uploads,
      pastes,
      bytes: mix.reduce((sum, entry) => sum + entry.bytes, 0),
      activeDays: days.filter((count) => count > 0).length,
      views: Number(totalRow?.views ?? 0),
      downloads: Number(totalRow?.downloads ?? 0),
      links: linkCount,
      linkClicks,
      folders,
      tags,
    },
    days,
    hours,
    weekdays,
    months,
    clock: clock && {
      ...clock,
      weekendShare: uploads ? weekend / uploads : 0,
    },
    streak: longestStreak(year, days),
    busiestDay,
    mix,
    archetype: archetype(mix, linkCount),
    language: language ? { name: language[0], files: language[1] } : null,
    hits: hits.map((file) => ({
      ...fileOf(file),
      views: file.views,
      downloads: file.downloads,
    })),
    unopened: totalRow?.unopened ?? 0,
    biggest: biggest
      ? { ...fileOf(biggest), bytes: mbToBytes(biggest.size) }
      : null,
    first: first ? fileOf(first) : null,
    last: last ? fileOf(last) : null,
    topTag: topTag[0] && topTag[0].files > 0 ? topTag[0] : null,
    words: topWords(wordSources.map((row) => row.text)),
    links: {
      domains: [...domains]
        .map(([domain, entry]) => ({ domain, ...entry }))
        .sort((a, b) => b.links - a.links || b.clicks - a.clicks)
        .slice(0, 5),
      top: topLink
        ? {
            code: topLink.shortCode,
            domain: linkDomain(topLink.targetUrl) ?? '',
            clicks: topLink.clicks,
          }
        : null,
    },
    privacy: {
      private: totalRow?.private ?? 0,
      protected: totalRow?.protected ?? 0,
      expiring: totalRow?.expiring ?? 0,
    },
    rank: rankBand(
      uploads,
      counts.map((row) => row.uploads)
    ),
  }
}
