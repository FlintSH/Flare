import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import type { AgentPrincipal } from '@/lib/mcp/auth'
import { ToolError } from '@/lib/mcp/tool'
import {
  MAX_OUTSTANDING_TRANSFERS,
  TransferLimitError,
  createDownloadUrl,
  createEntryUrl,
  entryOf,
  findTransfer,
  modeOf,
  releaseUpload,
  uploadOf,
} from '@/lib/mcp/transfer'
import { startTransferCleanupWorker } from '@/lib/mcp/worker'

// Claims, limits, expiry and the sweep are questions for PostgreSQL:
// database.test.ts asks them.
const agentTransfer = vi.hoisted(() => ({
  deleteMany: vi.fn(),
  count: vi.fn(),
  create: vi.fn(),
  findUnique: vi.fn(),
  updateMany: vi.fn(),
}))
const cleanupMocks = vi.hoisted(() => ({
  executeRaw: vi.fn(),
  cleanUpSignIn: vi.fn(),
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    agentTransfer,
    $executeRaw: cleanupMocks.executeRaw,
    $transaction: async (run: (tx: unknown) => Promise<unknown>) =>
      run({ agentTransfer, $queryRaw: async () => [] }),
  },
}))
vi.mock('@/lib/oauth/cleanup', () => ({
  CLEANUP_BATCH_LIMIT: 1000,
  cleanUpSignIn: cleanupMocks.cleanUpSignIn,
}))

const ORIGIN = 'https://flare.test'

const principal = (
  credentialKey = 'token:token-1',
  userId = 'owner'
): AgentPrincipal => ({ user: { id: userId }, credentialKey }) as AgentPrincipal

/** The row the only call made. */
const made = () => {
  expect(agentTransfer.create).toHaveBeenCalledOnce()
  return agentTransfer.create.mock.calls[0][0].data
}

beforeEach(() => {
  vi.resetAllMocks()
  agentTransfer.count.mockResolvedValue(0)
})

it('reads a row without options as an upload with none', () => {
  expect(uploadOf({ options: null } as never)).toEqual({ options: {} })
})

it("refuses at the limit of this account's credential, worded for the agent", async () => {
  agentTransfer.count.mockResolvedValue(MAX_OUTSTANDING_TRANSFERS)
  const refusal = await createDownloadUrl(
    principal('token:token-1', 'someone-else'),
    ORIGIN,
    'file-9'
  ).catch((error: unknown) => error)
  expect(refusal).toBeInstanceOf(TransferLimitError)
  expect(refusal).toBeInstanceOf(ToolError)
  expect(refusal).toMatchObject({ outcome: 'failure' })
  // The same credential key under another account is counted apart.
  expect(agentTransfer.count).toHaveBeenCalledExactlyOnceWith({
    where: {
      userId: 'someone-else',
      credential: 'token:token-1',
      kind: { in: ['download', 'archive-entry'] },
    },
  })
  expect(agentTransfer.create).not.toHaveBeenCalled()
})

it('never fails the request when releasing cannot be written', async () => {
  agentTransfer.updateMany.mockRejectedValueOnce(
    new Error('Database unavailable')
  )
  await expect(
    releaseUpload({ id: 'transfer-1', createdAt: new Date() }, new Date())
  ).resolves.toBeUndefined()
})

describe('finding a transfer', () => {
  it.each([
    [''],
    ['short'],
    ['a'.repeat(42)],
    ['a'.repeat(44)],
    [`${'a'.repeat(42)}/`],
    [`${'a'.repeat(42)}.`],
    [`${'a'.repeat(42)}%`],
    [`${'a'.repeat(42)} `],
    ['../../../../etc/passwd/aaaaaaaaaaaaaaaaaaaaaaa'],
  ])('refuses %j without looking it up', async (secret) => {
    expect(await findTransfer(secret, 'download')).toBeNull()
    expect(await findTransfer(secret, 'upload')).toBeNull()
    expect(agentTransfer.findUnique).not.toHaveBeenCalled()
  })
})

describe('a link to one entry of an archive', () => {
  it.each([
    [{ path: '' }],
    [{ path: 'x'.repeat(4097) }],
    [{ position: -1 }],
    [{ position: 1.5 }],
    [{ position: 1_000_000_000 }],
    [{ path: 'a.txt', position: 1 }],
    [{ path: 'a.txt', inline: true }],
    [{}],
  ])('makes no link for the entry %j', async (entry) => {
    await expect(
      createEntryUrl(principal(), ORIGIN, 'file-9', entry as never)
    ).rejects.toThrow()
    expect(agentTransfer.create).not.toHaveBeenCalled()
  })

  it.each([
    [null],
    [{}],
    [{ entry: null }],
    [{ entry: 'docs/readme.md' }],
    [{ entry: { path: '' } }],
    [{ entry: { position: '3' } }],
    [{ entry: { path: 'a.txt', position: 3 } }],
    // What an upload URL keeps is not an entry.
    [{ options: {}, filename: 'a.txt' }],
  ])('reads no entry back from a row that holds %j', (options) => {
    expect(entryOf({ options } as never)).toBeNull()
  })
})

describe('a link made in moderator mode', () => {
  it('records that it was, and for which account, on a file link', async () => {
    await createDownloadUrl(
      principal('token:mod', 'moderator'),
      ORIGIN,
      'file-9',
      'sam'
    )
    const row = made()
    // The row belongs to the moderator and the moderator's credential.
    expect(row).toMatchObject({
      userId: 'moderator',
      credential: 'token:mod',
      kind: 'download',
      fileId: 'file-9',
      options: { moderating: 'sam' },
    })
    expect(modeOf(row as never)).toEqual({ as: 'moderator', accountId: 'sam' })
  })

  it('records it beside the entry on an archive-entry link', async () => {
    await createEntryUrl(
      principal('token:mod', 'moderator'),
      ORIGIN,
      'file-9',
      { position: 3 },
      'sam'
    )
    const row = made()
    expect(row.options).toEqual({ entry: { position: 3 }, moderating: 'sam' })
    expect(entryOf(row as never)).toEqual({ position: 3 })
    expect(modeOf(row as never)).toEqual({ as: 'moderator', accountId: 'sam' })
  })

  it('leaves an owner link as it always was, and reads it as one', async () => {
    await createDownloadUrl(principal(), ORIGIN, 'file-1')
    await createEntryUrl(principal(), ORIGIN, 'file-2', { path: 'a.txt' })
    const rows = agentTransfer.create.mock.calls.map(([{ data }]) => data)
    expect(rows.map((row) => row.options)).toEqual([
      undefined,
      { entry: { path: 'a.txt' } },
    ])
    for (const row of rows)
      expect(modeOf(row as never)).toEqual({ as: 'owner' })
  })

  it.each([
    [{ moderating: '' }],
    [{ moderating: null }],
    [{ moderating: 7 }],
    [{ moderating: ['sam'] }],
    [{ entry: { path: 'a.txt' }, moderating: { id: 'sam' } }],
  ])(
    'reads no mode from a row that holds %j, so nothing may use it',
    (options) => {
      expect(modeOf({ options } as never)).toBeNull()
    }
  )
})

describe('startTransferCleanupWorker backlog draining', () => {
  let worker: ReturnType<typeof startTransferCleanupWorker> | undefined

  afterEach(() => {
    worker?.stop()
    worker = undefined
    vi.useRealTimers()
  })

  it('drains a full batch of 1000 deleted connections again after 1 second', async () => {
    vi.useFakeTimers()
    cleanupMocks.executeRaw.mockResolvedValue(0)
    cleanupMocks.cleanUpSignIn
      .mockResolvedValueOnce({
        codes: 0,
        clients: 0,
        pairs: 0,
        connections: 1000,
      })
      .mockResolvedValueOnce({
        codes: 0,
        clients: 0,
        pairs: 0,
        connections: 12,
      })

    worker = startTransferCleanupWorker()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(cleanupMocks.cleanUpSignIn).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(cleanupMocks.cleanUpSignIn).toHaveBeenCalledTimes(2)

    // Partial batch stops draining until the next 15-minute interval.
    await vi.advanceTimersByTimeAsync(10_000)
    expect(cleanupMocks.cleanUpSignIn).toHaveBeenCalledTimes(2)
  })

  it('drains a full batch of 1000 expired transfers again after 1 second', async () => {
    vi.useFakeTimers()
    cleanupMocks.executeRaw.mockResolvedValueOnce(1000).mockResolvedValueOnce(5)
    cleanupMocks.cleanUpSignIn.mockResolvedValue({
      codes: 0,
      clients: 0,
      pairs: 0,
      connections: 0,
    })

    worker = startTransferCleanupWorker()
    await vi.advanceTimersByTimeAsync(15 * 60_000)
    expect(cleanupMocks.executeRaw).toHaveBeenCalledTimes(1)

    await vi.advanceTimersByTimeAsync(1_000)
    expect(cleanupMocks.executeRaw).toHaveBeenCalledTimes(2)
  })
})
