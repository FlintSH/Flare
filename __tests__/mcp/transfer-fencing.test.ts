import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  EXPORT_HOLD_HOURS,
  EXPORT_MINUTES,
  HOLD_HOURS,
  START_MINUTES,
  claimExport,
  deleteExpiredTransfers,
  endExport,
  keepTransfer,
  releaseExport,
} from '@/lib/mcp/transfer'

type Row = {
  id: string
  secretHash: string
  userId: string
  credential: string
  kind: string
  fileId: string | null
  options: unknown
  expiresAt: Date
  claimedAt: Date | null
  filesLeft: number
  createdAt: Date
}

type Where = {
  id?: string
  claimedAt?: Date | null
  expiresAt?: { gt?: Date; lte?: Date; lt?: Date }
}

const table = vi.hoisted(() => ({ rows: [] as Row[] }))

function matches(row: Row, where: Where): boolean {
  if (where.id !== undefined && row.id !== where.id) return false
  if ('claimedAt' in where) {
    if (where.claimedAt === null) {
      if (row.claimedAt !== null) return false
    } else if (
      !(where.claimedAt instanceof Date) ||
      row.claimedAt === null ||
      row.claimedAt.getTime() !== where.claimedAt.getTime()
    ) {
      return false
    }
  }
  if (where.expiresAt?.gt && !(row.expiresAt > where.expiresAt.gt)) return false
  if (where.expiresAt?.lte && !(row.expiresAt <= where.expiresAt.lte))
    return false
  if (where.expiresAt?.lt && !(row.expiresAt < where.expiresAt.lt)) return false
  return true
}

const mockAgentTransfer = vi.hoisted(() => ({
  findUnique: vi.fn(),
  updateMany: vi.fn(),
  deleteMany: vi.fn(),
}))
const mockExecuteRaw = vi.hoisted(() => vi.fn())

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    $executeRaw: mockExecuteRaw,
    agentTransfer: mockAgentTransfer,
  },
}))
vi.mock('@/lib/logger', () => ({
  createLogger: () => ({ warn: vi.fn() }),
}))
vi.mock('@/lib/mcp/publish-check', () => ({ stillSignedIn: vi.fn() }))

const BASE = new Date('2026-12-01T12:00:00.000Z')
const minutes = (n: number) => new Date(BASE.getTime() + n * 60_000)

function seed(kind: 'upload' | 'export'): Row {
  const row: Row = {
    id: `${kind}-1`,
    secretHash: `hash-${kind}-1`,
    userId: 'owner',
    credential: 'token:token-1',
    kind,
    fileId: null,
    options: kind === 'upload' ? { options: {} } : null,
    expiresAt: minutes(kind === 'upload' ? START_MINUTES : EXPORT_MINUTES),
    claimedAt: null,
    filesLeft: 1,
    createdAt: BASE,
  }
  table.rows.push(row)
  return row
}

beforeEach(() => {
  vi.useFakeTimers()
  vi.setSystemTime(BASE)
  table.rows = []
  mockAgentTransfer.findUnique.mockImplementation(
    async ({ where }: { where: Where }) =>
      table.rows.find((row) => matches(row, where)) ?? null
  )
  mockAgentTransfer.updateMany.mockImplementation(
    async ({ where, data }: { where: Where; data: Partial<Row> }) => {
      const found = table.rows.filter((row) => matches(row, where))
      for (const row of found) Object.assign(row, data)
      return { count: found.length }
    }
  )
  mockAgentTransfer.deleteMany.mockImplementation(
    async ({ where }: { where: Where }) => {
      const before = table.rows.length
      table.rows = table.rows.filter((row) => !matches(row, where))
      return { count: before - table.rows.length }
    }
  )
  mockExecuteRaw.mockImplementation(
    async (_sql: TemplateStringsArray, cutoff: Date) => {
      const before = table.rows.length
      table.rows = table.rows.filter((row) => row.expiresAt > cutoff)
      return before - table.rows.length
    }
  )
})

afterEach(() => {
  vi.useRealTimers()
})

describe('a transfer URL whose request takes longer than the URL had', () => {
  it('prevents a stale releaseExport or endExport from disrupting a newer active export claim', async () => {
    const row = seed('export')

    const claim1 = minutes(0)
    expect(await claimExport(row.id, claim1)).toBe(true)
    await releaseExport(row.id, claim1)
    expect(row.claimedAt).toBeNull()
    expect(row.expiresAt).toEqual(minutes(EXPORT_MINUTES))

    const claim2 = minutes(2)
    vi.setSystemTime(claim2)
    expect(await claimExport(row.id, claim2)).toBe(true)
    const holdExpiry = new Date(
      claim2.getTime() + EXPORT_HOLD_HOURS * 60 * 60_000
    )

    vi.setSystemTime(minutes(EXPORT_MINUTES + 5))
    await releaseExport(row.id, claim1)
    await endExport(row.id, claim1)

    // Newer active export remains claimed, un-swept, and non-reclaimable.
    expect(row.claimedAt).toEqual(claim2)
    expect(row.expiresAt).toEqual(holdExpiry)
    expect(await claimExport(row.id, minutes(EXPORT_MINUTES + 6))).toBe(false)
    expect(await deleteExpiredTransfers()).toBe(0)
    expect(table.rows).toHaveLength(1)

    // Ending with the matching claim timestamp removes the row cleanly.
    await endExport(row.id, claim2)
    expect(table.rows).toHaveLength(0)
  })

  it('ignores releaseExport when the ticket is already unclaimed', async () => {
    const row = seed('export')
    const customExpiry = minutes(30)
    row.expiresAt = customExpiry
    await releaseExport(row.id)
    expect(row.claimedAt).toBeNull()
    expect(row.expiresAt).toEqual(customExpiry)
  })

  it('keeps an upload URL from the sweep while its first file arrives, and never claims it', async () => {
    const row = seed('upload')
    // The file starts to arrive in the last minute the URL had.
    const start = minutes(START_MINUTES - 1)
    vi.setSystemTime(start)
    await keepTransfer({ ...row } as never)
    const held = new Date(start.getTime() + HOLD_HOURS * 60 * 60_000)
    expect(row.expiresAt).toEqual(held)

    // Still arriving long after, with nothing swept under it.
    vi.setSystemTime(minutes(START_MINUTES + 600))
    expect(await deleteExpiredTransfers()).toBe(0)
    // A request that read the row before the first one kept it.
    await keepTransfer({ ...row, expiresAt: minutes(START_MINUTES) } as never)
    expect(row.expiresAt.getTime()).toBeGreaterThan(held.getTime())
    expect(row.claimedAt).toBeNull()

    // A day without a use, and it goes.
    vi.setSystemTime(new Date(row.expiresAt.getTime()))
    expect(await deleteExpiredTransfers()).toBe(1)
    expect(table.rows).toHaveLength(0)
  })
})
