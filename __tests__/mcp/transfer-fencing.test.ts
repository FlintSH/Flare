import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import {
  EXPORT_HOLD_HOURS,
  EXPORT_MINUTES,
  UPLOAD_HOLD_HOURS,
  UPLOAD_MINUTES,
  claimExport,
  claimUpload,
  consumeUpload,
  deleteExpiredTransfers,
  endExport,
  releaseExport,
  releaseUpload,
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
  createdAt: Date
}

type Where = {
  id?: string
  claimedAt?: Date | null
  expiresAt?: { gt?: Date; lte?: Date }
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
    expiresAt: minutes(kind === 'upload' ? UPLOAD_MINUTES : EXPORT_MINUTES),
    claimedAt: null,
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

describe('fenced MCP transfer ticket claim/release/consume lifecycle', () => {
  it('prevents a delayed or duplicate releaseUpload from clearing a newer active upload claim or rewinding its expiry', async () => {
    const row = seed('upload')

    // Request 1 claims at t=0, fails, and releases with its own claim timestamp.
    const claim1 = minutes(0)
    expect(await claimUpload(row.id, claim1)).toBe(true)
    await releaseUpload(row.id, claim1)
    expect(row.claimedAt).toBeNull()
    expect(row.expiresAt).toEqual(minutes(UPLOAD_MINUTES))

    // Request 2 claims at t=1m -> holds the ticket for 24h.
    const claim2 = minutes(1)
    vi.setSystemTime(claim2)
    expect(await claimUpload(row.id, claim2)).toBe(true)
    const holdExpiry = new Date(
      claim2.getTime() + UPLOAD_HOLD_HOURS * 60 * 60_000
    )
    expect(row.claimedAt).toEqual(claim2)
    expect(row.expiresAt).toEqual(holdExpiry)

    // Advance past the original 15-minute window while Request 2 is still uploading.
    vi.setSystemTime(minutes(UPLOAD_MINUTES + 5))

    // A delayed/duplicate release carrying Request 1's stale claim timestamp arrives!
    await releaseUpload(row.id, claim1)

    // Request 2's active claim and 24h hold MUST stay untouched:
    // neither a third request can dual-claim nor can the sweep delete it mid-upload.
    expect(row.claimedAt).toEqual(claim2)
    expect(row.expiresAt).toEqual(holdExpiry)
    expect(await claimUpload(row.id, minutes(UPLOAD_MINUTES + 6))).toBe(false)
    expect(await deleteExpiredTransfers()).toBe(0)
    expect(table.rows).toHaveLength(1)
  })

  it('fences consumeUpload by claimedAt so a stale caller cannot consume a newer claim', async () => {
    const row = seed('upload')
    const claim1 = minutes(0)
    expect(await claimUpload(row.id, claim1)).toBe(true)
    await releaseUpload(row.id, claim1)

    const claim2 = minutes(2)
    vi.setSystemTime(claim2)
    expect(await claimUpload(row.id, claim2)).toBe(true)

    const tx = { agentTransfer: mockAgentTransfer } as never
    expect(await consumeUpload(tx, row.id, claim1)).toBe(false)
    expect(table.rows).toHaveLength(1)

    expect(await consumeUpload(tx, row.id, claim2)).toBe(true)
    expect(table.rows).toHaveLength(0)
  })

  it('prevents a stale releaseExport or endExport from disrupting a newer active export claim', async () => {
    const row = seed('export')

    const claim1 = minutes(0)
    expect(await claimExport(row.id, claim1)).toBe(true)
    await releaseExport(row.id, claim1)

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

  it('ignores releaseUpload and releaseExport when the ticket is already unclaimed', async () => {
    const uploadRow = seed('upload')
    const customExpiry = minutes(30)
    uploadRow.expiresAt = customExpiry
    await releaseUpload(uploadRow.id)
    expect(uploadRow.claimedAt).toBeNull()
    expect(uploadRow.expiresAt).toEqual(customExpiry)

    const exportRow = seed('export')
    exportRow.expiresAt = customExpiry
    await releaseExport(exportRow.id)
    expect(exportRow.claimedAt).toBeNull()
    expect(exportRow.expiresAt).toEqual(customExpiry)
  })
})
