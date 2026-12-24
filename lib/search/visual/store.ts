import { viaDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'

import { VISUAL_MODEL } from './model'
import {
  type Scored,
  bestSimilarity,
  frameLengths,
  prepareQuery,
} from './vectors'

/** The files one query read, their vectors back to back. */
type Page = {
  /** Null for a file read again since, or found deleted. */
  ids: (string | null)[]
  frames: Uint8Array
  vectors: Int8Array
  /** Each frame's `frameLengths`, in the order of `vectors`. */
  lengths: Float32Array
}

/**
 * One account's vectors, kept in memory so a search reads them once. Each
 * search reads the rows written since shortly before the newest one seen.
 * Deleted files are left out once a search finds one (`forgetFiles`), and
 * dropped when the whole set is read again after `RELOAD_MS`.
 */
type AccountVectors = {
  /** Replaced, not changed: a search may be going through them. */
  pages: Page[]
  newest: number
  /** Rows written within `OVERLAP_MS` of `newest`, by file, as read. */
  recent: Map<string, number>
  loadedAt: number
  bytes: number
}

/** Accounts' vectors kept, in bytes, least recently searched dropped first. */
const CACHE_BYTES = 128 * 1024 ** 2
/** The whole set is read again after this, dropping deleted files. */
const RELOAD_MS = 10 * 60 * 1000
/** Files read in one query; other requests are answered between two. */
const PAGE_FILES = 4096
/** Vectors scored before other requests are answered. */
const YIELD_FRAMES = 16_384
/**
 * Rows are read again from this long before the newest one seen: a row's
 * time is set just before it is written, so with several workers an earlier
 * time can commit after a later one.
 */
const OVERLAP_MS = 5 * 60 * 1000

type StoreState = {
  /** Least recently used first. */
  accounts: Map<string, AccountVectors>
  loading: Map<string, Promise<AccountVectors>>
}

const state: StoreState = {
  accounts: new Map(),
  loading: new Map(),
}

type ReadPage = Omit<Page, 'ids'> & { ids: string[]; times: number[] }

/** A page of the account's rows, oldest first. Null when there are none. */
async function readPage(
  userId: string,
  where: string,
  values: unknown[]
): Promise<ReadPage | null> {
  const width = VISUAL_MODEL.dimensions
  // A row whose bytes don't fit its frames counts as one without any.
  const text = `
    SELECT string_agg("fileId", ',' ORDER BY "createdAt", "fileId") AS ids,
      string_agg((extract(epoch FROM "createdAt") * 1000)::int8::text, ','
        ORDER BY "createdAt", "fileId") AS times,
      string_agg(CASE WHEN fits THEN frames ELSE 0 END::text, ','
        ORDER BY "createdAt", "fileId") AS frames,
      string_agg(CASE WHEN fits THEN vectors ELSE '' END, ''
        ORDER BY "createdAt", "fileId") AS vectors
    FROM (
      SELECT "fileId", "createdAt", frames, vectors,
        length(vectors) = frames * ${width} AS fits
      FROM "FileVisualIndex"
      WHERE "userId" = $1 AND model = $2 AND ${where}
      ORDER BY "createdAt", "fileId" LIMIT ${PAGE_FILES}
    ) page`
  type Row = Record<'ids' | 'times' | 'frames', string> & {
    vectors: Uint8Array
  }
  const parameters = [userId, VISUAL_MODEL.id, ...values]
  const [row] = await viaDirectPool<Row[]>(
    (query) => query<Row>(text, parameters),
    () => prisma.$queryRawUnsafe<Row[]>(text, ...parameters)
  )
  if (!row?.ids) return null
  const { buffer, byteOffset, length } = row.vectors
  const vectors = new Int8Array(buffer, byteOffset, length)
  return {
    ids: row.ids.split(','),
    times: row.times.split(',').map(Number),
    frames: Uint8Array.from(row.frames.split(','), Number),
    vectors,
    lengths: frameLengths(vectors, width),
  }
}

/** The pages without these files. */
function without(pages: Page[], files: Set<string | null>): Page[] {
  return pages.map((page) =>
    page.ids.some((id) => files.has(id))
      ? { ...page, ids: page.ids.map((id) => (files.has(id) ? null : id)) }
      : page
  )
}

/** Adds a page; its files replace the copies already held. */
function add(entry: AccountVectors, { times, ...page }: ReadPage) {
  const last = times[times.length - 1]
  // Only files written since loading began can be held already.
  const held =
    last < entry.loadedAt - OVERLAP_MS
      ? entry.pages
      : without(entry.pages, new Set(page.ids))
  entry.pages = [...held, page]
  entry.bytes +=
    page.vectors.length + page.lengths.byteLength + page.ids.length * 64
  entry.newest = Math.max(entry.newest, last)
  const since = entry.newest - OVERLAP_MS
  for (const [id, at] of entry.recent) if (at < since) entry.recent.delete(id)
  page.ids.forEach((id, index) => {
    if (times[index] >= since) entry.recent.set(id, times[index])
  })
}

async function readAll(userId: string): Promise<AccountVectors> {
  const entry: AccountVectors = {
    pages: [],
    newest: 0,
    recent: new Map(),
    loadedAt: Date.now(),
    bytes: 0,
  }
  let after: [time: number, id: string] = [0, '']
  for (;;) {
    const page = await readPage(
      userId,
      `("createdAt", "fileId") > (to_timestamp($3::float8 / 1000) AT TIME ZONE 'UTC', $4)`,
      after
    )
    if (!page) return entry
    add(entry, page)
    if (page.ids.length < PAGE_FILES) return entry
    after = [page.times.at(-1)!, page.ids.at(-1)!]
  }
}

/**
 * Adds the rows written since shortly before the newest held one that aren't
 * held already. Their times are read first, so the vectors of rows held
 * already aren't read again.
 */
async function readChanged(userId: string, held: AccountVectors) {
  const stamps = await prisma.fileVisualIndex.findMany({
    where: {
      userId,
      model: VISUAL_MODEL.id,
      createdAt: { gt: new Date(held.newest - OVERLAP_MS) },
    },
    select: { fileId: true, createdAt: true },
  })
  const changed = stamps
    .filter((row) => held.recent.get(row.fileId) !== row.createdAt.getTime())
    .map(({ fileId }) => fileId)
  for (let at = 0; at < changed.length; at += PAGE_FILES) {
    const page = await readPage(
      userId,
      `"fileId" = ANY(string_to_array($3, ','))`,
      [changed.slice(at, at + PAGE_FILES).join()]
    )
    if (page) add(held, page)
  }
}

/** Leaves files a search found deleted out of later ones. */
export function forgetFiles(userId: string, files: Set<string>) {
  const held = state.accounts.get(userId)
  if (held) held.pages = without(held.pages, files)
}

function keep(userId: string, entry: AccountVectors) {
  state.accounts.delete(userId)
  // An account larger than the whole cache is read for each search instead.
  if (entry.bytes > CACHE_BYTES) return
  state.accounts.set(userId, entry)
  let bytes = 0
  for (const kept of state.accounts.values()) bytes += kept.bytes
  for (const [oldest, kept] of state.accounts) {
    if (bytes <= CACHE_BYTES || oldest === userId) break
    state.accounts.delete(oldest)
    bytes -= kept.bytes
  }
}

async function accountVectors(userId: string): Promise<AccountVectors> {
  const loading = state.loading.get(userId)
  if (loading) return loading
  const held = state.accounts.get(userId)
  const fresh =
    held && Date.now() - held.loadedAt < RELOAD_MS ? held : undefined
  const load = (async () => {
    if (fresh) await readChanged(userId, fresh)
    const entry = fresh ?? (await readAll(userId))
    keep(userId, entry)
    return entry
  })().finally(() => state.loading.delete(userId))
  state.loading.set(userId, load)
  return load
}

/** Every indexed file of the account with its similarity to the query. */
export async function scoreAccount(
  userId: string,
  query: Float32Array
): Promise<Scored[]> {
  const { pages } = await accountVectors(userId)
  const prepared = prepareQuery(query)
  const scored: Scored[] = []
  let sinceYield = 0
  for (const { ids, frames, vectors, lengths } of pages) {
    let first = 0
    for (let index = 0; index < ids.length; index++) {
      const fileId = ids[index]
      if (fileId !== null && frames[index] > 0)
        scored.push({
          fileId,
          score: bestSimilarity(
            prepared,
            vectors,
            lengths,
            frames[index],
            first
          ),
        })
      first += frames[index]
    }
    sinceYield += first
    if (sinceYield < YIELD_FRAMES) continue
    sinceYield = 0
    await new Promise((resolve) => setImmediate(resolve))
  }
  return scored
}

/** Forgets every account's vectors, as when indexing starts over. */
export function forgetVectors() {
  state.accounts.clear()
}
