import { prisma } from '@/lib/database/prisma'

import { VISUAL_MODEL } from './model'
import {
  type Scored,
  bestSimilarity,
  frameLengths,
  prepareQuery,
} from './vectors'

/**
 * One account's vectors, kept in memory so a search reads them once. Each
 * search reads the rows written since shortly before the newest one seen.
 * Deleted files are dropped when the whole set is read again: after
 * `RELOAD_MS`, or sooner when a search finds one (`forgetDeleted`).
 */
type AccountVectors = {
  ids: string[]
  frames: Uint8Array
  /** Where each file's vectors start in `vectors`, in vectors. */
  starts: Uint32Array
  vectors: Int8Array
  /** Each frame's `frameLengths`, in the order of `vectors`. */
  lengths: Float32Array
  newest: Date
  /** Rows written within `OVERLAP_MS` of `newest`, by file, as read. */
  recent: Map<string, number>
  loadedAt: number
  bytes: number
}

/** Accounts' vectors kept, in bytes, least recently searched dropped first. */
const CACHE_BYTES = 128 * 1024 ** 2
/** The whole set is read again after this, dropping deleted files. */
const RELOAD_MS = 10 * 60 * 1000
/**
 * Rows are read again from this long before the newest one seen: a row's
 * time is set just before it is written, so with several workers an earlier
 * time can commit after a later one.
 */
const OVERLAP_MS = 5 * 60 * 1000

type StoreState = {
  /** Least recently used first. */
  accounts: Map<string, AccountVectors>
  bytes: number
  loading: Map<string, Promise<AccountVectors>>
}

const stateKey = Symbol.for('flare.search.visualStore')
const processState = globalThis as typeof globalThis & {
  [stateKey]?: StoreState
}
const state: StoreState = (processState[stateKey] ??= {
  accounts: new Map(),
  bytes: 0,
  loading: new Map(),
})

type Row = {
  fileId: string
  vectors: Uint8Array
  frames: number
  createdAt: Date
}

function build(rows: Row[], base?: AccountVectors): AccountVectors {
  const width = VISUAL_MODEL.dimensions
  // Rows read again replace the copy already held.
  const replaced = new Set(rows.map(({ fileId }) => fileId))
  const kept: {
    id: string
    frames: number
    vectors: Int8Array
    lengths: Float32Array
  }[] = []
  if (base)
    base.ids.forEach((id, index) => {
      if (replaced.has(id)) return
      const first = base.starts[index]
      const frames = base.frames[index]
      kept.push({
        id,
        frames,
        vectors: base.vectors.subarray(first * width, (first + frames) * width),
        lengths: base.lengths.subarray(first, first + frames),
      })
    })
  for (const row of rows)
    if (row.frames > 0 && row.vectors.length === row.frames * width) {
      const vectors = new Int8Array(
        row.vectors.buffer,
        row.vectors.byteOffset,
        row.vectors.length
      )
      kept.push({
        id: row.fileId,
        frames: row.frames,
        vectors,
        lengths: frameLengths(vectors, width),
      })
    }
  const total = kept.reduce((sum, entry) => sum + entry.frames, 0)
  const vectors = new Int8Array(total * width)
  const lengths = new Float32Array(total)
  const starts = new Uint32Array(kept.length)
  const frames = new Uint8Array(kept.length)
  let at = 0
  kept.forEach((entry, index) => {
    starts[index] = at
    frames[index] = entry.frames
    vectors.set(entry.vectors, at * width)
    lengths.set(entry.lengths, at)
    at += entry.frames
  })
  const newest = rows.reduce(
    (latest, row) => (row.createdAt > latest ? row.createdAt : latest),
    base?.newest ?? new Date(0)
  )
  const recent = new Map<string, number>()
  const since = newest.getTime() - OVERLAP_MS
  for (const [id, at] of base?.recent ?? []) if (at >= since) recent.set(id, at)
  for (const row of rows)
    if (row.createdAt.getTime() >= since)
      recent.set(row.fileId, row.createdAt.getTime())
  return {
    ids: kept.map(({ id }) => id),
    frames,
    starts,
    vectors,
    lengths,
    newest,
    recent,
    loadedAt: base?.loadedAt ?? Date.now(),
    bytes: vectors.length + lengths.byteLength + kept.length * 64,
  }
}

function read(userId: string): Promise<Row[]> {
  return prisma.fileVisualIndex.findMany({
    where: { userId, model: VISUAL_MODEL.id },
    select: { fileId: true, vectors: true, frames: true, createdAt: true },
  })
}

/**
 * Rows written since shortly before the newest held one that aren't held
 * already. Their times are read first, so the vectors of rows held already
 * aren't read again.
 */
async function readChanged(
  userId: string,
  held: AccountVectors
): Promise<Row[]> {
  const stamps = await prisma.fileVisualIndex.findMany({
    where: {
      userId,
      model: VISUAL_MODEL.id,
      createdAt: { gt: new Date(held.newest.getTime() - OVERLAP_MS) },
    },
    select: { fileId: true, createdAt: true },
  })
  const changed = stamps
    .filter((row) => held.recent.get(row.fileId) !== row.createdAt.getTime())
    .map(({ fileId }) => fileId)
  if (!changed.length) return []
  return prisma.fileVisualIndex.findMany({
    where: { userId, model: VISUAL_MODEL.id, fileId: { in: changed } },
    select: { fileId: true, vectors: true, frames: true, createdAt: true },
  })
}

function drop(userId: string) {
  const held = state.accounts.get(userId)
  if (!held) return
  state.accounts.delete(userId)
  state.bytes -= held.bytes
}

function keep(userId: string, entry: AccountVectors) {
  drop(userId)
  // An account larger than the whole cache is read for each search instead.
  if (entry.bytes > CACHE_BYTES) return
  state.accounts.set(userId, entry)
  state.bytes += entry.bytes
  for (const [oldest, kept] of state.accounts) {
    if (state.bytes <= CACHE_BYTES || oldest === userId) break
    state.accounts.delete(oldest)
    state.bytes -= kept.bytes
  }
}

async function accountVectors(userId: string): Promise<AccountVectors> {
  const loading = state.loading.get(userId)
  if (loading) return loading
  const held = state.accounts.get(userId)
  const fresh =
    held && Date.now() - held.loadedAt < RELOAD_MS ? held : undefined
  const load = (async () => {
    if (!fresh) {
      const entry = build(await read(userId))
      keep(userId, entry)
      return entry
    }
    const rows = await readChanged(userId, fresh)
    if (!rows.length) {
      // Most recently used, without copying anything.
      keep(userId, fresh)
      return fresh
    }
    const entry = build(rows, fresh)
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
  const entry = await accountVectors(userId)
  const prepared = prepareQuery(query)
  const width = VISUAL_MODEL.dimensions
  return entry.ids.map((fileId, index) => {
    const first = entry.starts[index]
    const frames = entry.frames[index]
    return {
      fileId,
      score: bestSimilarity(
        prepared,
        entry.vectors.subarray(first * width, (first + frames) * width),
        entry.lengths.subarray(first, first + frames),
        frames
      ),
    }
  })
}

/**
 * Forgets an account's vectors after a search found files deleted since
 * they were read, so the next search reads the set again without them.
 */
export function forgetDeleted(userId: string) {
  drop(userId)
}

/** Forgets every account's vectors, as when indexing starts over. */
export function forgetVectors() {
  state.accounts.clear()
  state.bytes = 0
}
