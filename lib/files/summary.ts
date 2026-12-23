import { Prisma } from '@prisma/client'

import { mbToBytes } from '@/lib/utils/size'

import { checkTimeZone, withSearchPlan } from './timeline'

/** What a summary can count files by. */
export const SUMMARY_GROUPS = [
  'type',
  'folder',
  'tag',
  'visibility',
  'uploaded_by',
  'day',
  'month',
  'year',
] as const
export type SummaryGroup = (typeof SUMMARY_GROUPS)[number]

/** One row of a summary. `key` is null for files without what it counts by. */
export type SummaryRow = {
  key: string | null
  files: number
  bytes: number
}

const PERIOD_FORMAT = { day: 'YYYY-MM-DD', month: 'YYYY-MM', year: 'YYYY' }

function groupKey(by: SummaryGroup, timezone: string): Prisma.Sql {
  switch (by) {
    case 'type':
      return Prisma.sql`f."mimeType"`
    case 'folder':
      return Prisma.sql`f."vaultFolderId"`
    case 'tag':
      return Prisma.sql`ft."tagId"`
    case 'visibility':
      return Prisma.sql`CASE WHEN f.visibility = 'PRIVATE' THEN 'private' ELSE 'public' END`
    case 'uploaded_by':
      return Prisma.sql`CASE WHEN f."uploadedByAgent" THEN 'agent' ELSE 'person' END`
    default:
      // Upload times are stored in UTC without a zone.
      return Prisma.sql`to_char(f."uploadedAt" AT TIME ZONE 'UTC' AT TIME ZONE ${timezone}, ${PERIOD_FORMAT[by]})`
  }
}

/**
 * How many files the conditions of `fileListFilters` match and how much they
 * hold, for all of them and for each group: periods newest first, anything
 * else by how much it holds. A file with several tags counts under each of
 * them. `search` says that the conditions look for words.
 */
export async function summarizeFiles(
  conditions: Prisma.Sql,
  {
    by,
    timezone,
    search,
  }: { by: SummaryGroup; timezone: string; search: boolean }
): Promise<{ total: Omit<SummaryRow, 'key'>; groups: SummaryRow[] }> {
  checkTimeZone(timezone)
  type Counted = { files: bigint; megabytes: number | null }
  const read = ({ files, megabytes }: Counted) => ({
    files: Number(files),
    bytes: Math.round(mbToBytes(megabytes ?? 0)),
  })
  const tags =
    by === 'tag'
      ? Prisma.sql`LEFT JOIN "VaultFileTag" ft ON ft."fileId" = f.id AND ft.excluded = false`
      : Prisma.empty
  const order =
    by in PERIOD_FORMAT
      ? Prisma.sql`key DESC`
      : Prisma.sql`megabytes DESC NULLS LAST, files DESC, key`
  const [[total], groups] = await Promise.all([
    withSearchPlan(
      search,
      (db) => db.$queryRaw<Counted[]>`
        SELECT COUNT(*) AS files, SUM(f.size) AS megabytes
        FROM "File" f WHERE ${conditions}
      `
    ),
    withSearchPlan(
      search,
      (db) => db.$queryRaw<(Counted & { key: string | null })[]>`
        SELECT ${groupKey(by, timezone)} AS key, COUNT(*) AS files,
          SUM(f.size) AS megabytes
        FROM "File" f ${tags} WHERE ${conditions}
        GROUP BY 1 ORDER BY ${order}
      `
    ),
  ])
  return {
    total: read(total),
    groups: groups.map((row) => ({ key: row.key, ...read(row) })),
  }
}
