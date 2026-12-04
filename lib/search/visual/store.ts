import { prisma } from '@/lib/database/prisma'

import { VISUAL_MODEL } from './model'
import { type Scored, bestSimilarity, queryWeights } from './vectors'

/**
 * One account's vectors, kept in memory so a search reads them once. New
 * rows are read on each search after the newest one seen; deleted files are
 * dropped when the whole set is read again, and their IDs never reach a
 * result because results are read back from the files table.
 */
type AccountVectors = {
  ids: string[]
  frames: Uint8Array
  /** Where each file's vectors start in `vectors`, in vectors. */
  starts: Uint32Array
  vectors: Int8Array
  newest: Date
  loadedAt: number
  bytes: number
}

/** Accounts' vectors kept, in bytes, least recently searched dropped first. */
const CACHE_BYTES = 128 * 1024 ** 2
/** The whole set is read again after this, dropping deleted files. */
const RELOAD_MS = 10 * 60 * 1000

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
  const kept: { id: string; frames: number; vectors: Int8Array }[] = []
  if (base)
    base.ids.forEach((id, index) => {
      if (replaced.has(id)) return
      const start = base.starts[index] * width
      const frames = base.frames[index]
      kept.push({
        id,
        frames,
        vectors: base.vectors.subarray(start, start + frames * width),
      })
    })
  for (const row of rows)
    if (row.frames > 0 && row.vectors.length === row.frames * width)
      kept.push({
        id: row.fileId,
        frames: row.frames,
        vectors: new Int8Array(
          row.vectors.buffer,
          row.vectors.byteOffset,
          row.vectors.length
        ),
      })
  const total = kept.reduce((sum, entry) => sum + entry.frames, 0)
  const vectors = new Int8Array(total * width)
  const starts = new Uint32Array(kept.length)
  const frames = new Uint8Array(kept.length)
  let at = 0
  kept.forEach((entry, index) => {
    starts[index] = at
    frames[index] = entry.frames
    vectors.set(entry.vectors, at * width)
    at += entry.frames
  })
  const newest = rows.reduce(
    (latest, row) => (row.createdAt > latest ? row.createdAt : latest),
    base?.newest ?? new Date(0)
  )
  return {
    ids: kept.map(({ id }) => id),
    frames,
    starts,
    vectors,
    newest,
    loadedAt: base?.loadedAt ?? Date.now(),
    bytes: vectors.length + kept.length * 64,
  }
}

function read(userId: string, after?: Date): Promise<Row[]> {
  return prisma.fileVisualIndex.findMany({
    where: {
      userId,
      model: VISUAL_MODEL.id,
      ...(after && { createdAt: { gt: after } }),
    },
    select: { fileId: true, vectors: true, frames: true, createdAt: true },
  })
}

function keep(userId: string, entry: AccountVectors) {
  const replaced = state.accounts.get(userId)
  if (replaced) state.bytes -= replaced.bytes
  state.accounts.delete(userId)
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
    const entry = fresh
      ? build(await read(userId, fresh.newest), fresh)
      : build(await read(userId))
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
  const weights = queryWeights(query)
  const width = VISUAL_MODEL.dimensions
  return entry.ids.map((fileId, index) => {
    const start = entry.starts[index] * width
    const frames = entry.frames[index]
    return {
      fileId,
      score: bestSimilarity(
        weights,
        entry.vectors.subarray(start, start + frames * width),
        frames
      ),
    }
  })
}

/** Forgets every account's vectors, as when indexing starts over. */
export function forgetVectors() {
  state.accounts.clear()
  state.bytes = 0
}
