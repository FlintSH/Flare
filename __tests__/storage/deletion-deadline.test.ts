import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

const db = vi.hoisted(() => ({
  updateMany: vi.fn(async () => ({ count: 1 })),
  deleteMany: vi.fn(async () => ({ count: 1 })),
}))
const storage = vi.hoisted(() => ({
  kind: 'local' as const,
  deleteFile: vi.fn(),
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: { storageDeletion: db },
}))
vi.mock('@/lib/audit', () => ({ recordAudit: vi.fn(async () => {}) }))
vi.mock('@/lib/storage/target-provider', () => ({
  StorageTargetChangedError: class extends Error {},
  getStorageProviderForTarget: vi.fn(async (target: { provider: string }) =>
    target.provider === 'local'
      ? storage
      : { ...storage, kind: target.provider }
  ),
}))

const job = {
  id: 'job-1',
  ownerId: 'owner',
  path: 'uploads/.exports/export-1-run-1.zip',
  provider: 'local',
  target: { provider: 'local' },
  status: 'processing',
  attempts: 1,
  leaseId: 'lease-1',
  leaseUntil: new Date(Date.now() + 120_000),
  writePending: false,
  availableAt: new Date(),
  createdAt: new Date(),
  updatedAt: new Date(),
  lastError: null,
}

describe('a storage deletion that never answers', () => {
  beforeEach(() => {
    vi.useFakeTimers()
    vi.clearAllMocks()
    // Each test starts with storage that has nothing outstanding.
    const state = globalThis as unknown as Record<symbol, unknown>
    ;(
      state[Symbol.for('flare.storage.pending-deletions')] as
        Set<string> | undefined
    )?.clear()
    state[Symbol.for('flare.storage.local-deletions')] &&
      Object.assign(
        state[Symbol.for('flare.storage.local-deletions')] as object,
        { running: 0, waiting: [] }
      )
  })
  afterEach(() => vi.useRealTimers())

  it('is given up on and retried later, so the batch moves on', async () => {
    const { processStorageDeletion, STORAGE_DELETION_DEADLINE_MS } =
      await import('@/lib/storage/deletion')
    storage.deleteFile.mockImplementationOnce(() => new Promise(() => {}))
    let done: boolean | undefined
    void processStorageDeletion(job as never).then((result) => {
      done = result
    })
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_DEADLINE_MS + 1)
    expect(done).toBe(false)
    expect(db.deleteMany).not.toHaveBeenCalled()
    // Put back as pending for a later try.
    expect(db.updateMany).toHaveBeenLastCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({ status: 'pending', leaseId: null }),
      })
    )
  })

  it('never sends a retry while the delete it gave up on is outstanding', async () => {
    const { processStorageDeletion, STORAGE_DELETION_DEADLINE_MS } =
      await import('@/lib/storage/deletion')
    let answer = () => {}
    storage.deleteFile.mockImplementationOnce(
      () => new Promise<void>((resolve) => (answer = resolve))
    )
    const stuck = { ...job, id: 'job-2', path: 'uploads/owner/stuck.png' }
    const first = processStorageDeletion(stuck as never)
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_DEADLINE_MS + 1)
    await expect(first).resolves.toBe(false)
    // The retry comes round while storage still hasn't answered.
    await expect(processStorageDeletion(stuck as never)).resolves.toBe(false)
    expect(storage.deleteFile).toHaveBeenCalledTimes(1)
    // Deletions on other storage carry on meanwhile.
    storage.deleteFile.mockResolvedValueOnce(undefined)
    await expect(
      processStorageDeletion({
        ...job,
        id: 'job-3',
        provider: 's3',
        target: {
          provider: 's3',
          bucket: 'other',
          region: 'us-east-1',
          endpoint: '',
          forcePathStyle: false,
        },
        path: 'uploads/owner/fine.png',
      } as never)
    ).resolves.toBe(true)
    // Once storage answers, the next retry sends the delete again.
    answer()
    await vi.advanceTimersByTimeAsync(0)
    storage.deleteFile.mockResolvedValueOnce(undefined)
    await expect(processStorageDeletion(stuck as never)).resolves.toBe(true)
    expect(storage.deleteFile).toHaveBeenCalledTimes(3)
  })

  it('gives up on finding the storage too', async () => {
    const { processStorageDeletion, STORAGE_DELETION_DEADLINE_MS } =
      await import('@/lib/storage/deletion')
    const targets = await import('@/lib/storage/target-provider')
    const lookup = vi
      .spyOn(targets, 'getStorageProviderForTarget')
      .mockImplementationOnce(() => new Promise(() => {}))
    let done: boolean | undefined
    void processStorageDeletion({
      ...job,
      id: 'job-4',
      path: 'uploads/owner/lookup.png',
    } as never).then((result) => {
      done = result
    })
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_DEADLINE_MS + 1)
    expect(done).toBe(false)
    lookup.mockRestore()
    // Nothing was sent, so the next try goes ahead.
    storage.deleteFile.mockResolvedValueOnce(undefined)
    await expect(
      processStorageDeletion({
        ...job,
        id: 'job-4',
        path: 'uploads/owner/lookup.png',
      } as never)
    ).resolves.toBe(true)
  })

  it('sends one local delete at a time, so a hung volume keeps threads free', async () => {
    const {
      processStorageDeletion,
      STORAGE_DELETION_DEADLINE_MS,
      STORAGE_DELETION_LOCAL_AT_ONCE,
    } = await import('@/lib/storage/deletion')
    storage.deleteFile.mockImplementation(() => new Promise(() => {}))
    const tries = [1, 2, 3, 4].map((n) =>
      processStorageDeletion({
        ...job,
        id: `hung-${n}`,
        path: `uploads/owner/hung-${n}.png`,
      } as never)
    )
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_DEADLINE_MS + 1)
    await expect(Promise.all(tries)).resolves.toEqual([
      false,
      false,
      false,
      false,
    ])
    expect(storage.deleteFile).toHaveBeenCalledTimes(
      STORAGE_DELETION_LOCAL_AT_ONCE
    )
    // Those held back say why.
    expect(db.updateMany).toHaveBeenCalledWith(
      expect.objectContaining({
        data: expect.objectContaining({
          lastError: expect.stringContaining(
            'has not answered earlier deletes'
          ),
        }),
      })
    )
    storage.deleteFile.mockReset()
  })

  it('lets go of a job whose database write never answers, renewing nothing', async () => {
    const { processStorageDeletion, STORAGE_DELETION_LEASE_MS } =
      await import('@/lib/storage/deletion')
    storage.deleteFile.mockResolvedValueOnce(undefined)
    db.deleteMany.mockImplementationOnce(() => new Promise(() => {}))
    let done: boolean | undefined
    void processStorageDeletion({
      ...job,
      id: 'job-6',
      path: 'uploads/owner/write.png',
    } as never).then((result) => {
      done = result
    })
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_LEASE_MS + 1)
    expect(done).toBe(false)
    const renewals = db.updateMany.mock.calls.length
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_LEASE_MS)
    expect(db.updateMany.mock.calls.length).toBe(renewals)
  })

  it('starts nothing once a job’s deadline passes, however late the database answers', async () => {
    const { processStorageDeletion, STORAGE_DELETION_LEASE_MS } =
      await import('@/lib/storage/deletion')
    let answer = (_: { count: number }) => {}
    db.updateMany.mockImplementationOnce(
      () => new Promise((resolve) => (answer = resolve))
    )
    const done = processStorageDeletion({
      ...job,
      id: 'job-7',
      path: 'uploads/owner/late.png',
    } as never)
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_LEASE_MS + 1)
    await expect(done).resolves.toBe(false)
    // The first renewal answers after the job gave up.
    answer({ count: 1 })
    const renewals = db.updateMany.mock.calls.length
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_LEASE_MS)
    expect(storage.deleteFile).not.toHaveBeenCalled()
    expect(db.updateMany.mock.calls.length).toBe(renewals)
  })

  it('sends one delete when two jobs for the same object run at once', async () => {
    const { processStorageDeletion } = await import('@/lib/storage/deletion')
    let answer = () => {}
    storage.deleteFile.mockImplementationOnce(
      () => new Promise<void>((resolve) => (answer = resolve))
    )
    const same = (id: string) =>
      processStorageDeletion({
        ...job,
        id,
        provider: 's3',
        target: {
          provider: 's3',
          bucket: 'exports',
          region: 'us-east-1',
          endpoint: '',
          forcePathStyle: false,
        },
        path: 'uploads/.exports/export-9-run-1.zip',
      } as never)
    const first = same('original')
    const followUp = same('follow-up')
    await vi.advanceTimersByTimeAsync(0)
    await expect(followUp).resolves.toBe(false)
    answer()
    await expect(first).resolves.toBe(true)
    expect(storage.deleteFile).toHaveBeenCalledTimes(1)
  })

  it('sends a waiting local delete as soon as a slot frees', async () => {
    const { processStorageDeletion } = await import('@/lib/storage/deletion')
    const answers: (() => void)[] = []
    storage.deleteFile.mockImplementation(
      () => new Promise<void>((resolve) => answers.push(resolve))
    )
    const tries = [1, 2].map((n) =>
      processStorageDeletion({
        ...job,
        id: `slot-${n}`,
        path: `uploads/owner/slot-${n}.png`,
      } as never)
    )
    await vi.advanceTimersByTimeAsync(0)
    expect(storage.deleteFile).toHaveBeenCalledTimes(1)
    answers[0]()
    await vi.advanceTimersByTimeAsync(0)
    expect(storage.deleteFile).toHaveBeenCalledTimes(2)
    answers[1]()
    await expect(Promise.all(tries)).resolves.toEqual([true, true])
    storage.deleteFile.mockReset()
  })

  it('gives a claim back after a short wait for a local slot', async () => {
    const { processStorageDeletion, STORAGE_DELETION_SLOT_WAIT_MS } =
      await import('@/lib/storage/deletion')
    storage.deleteFile.mockImplementation(() => new Promise(() => {}))
    const waiting = (n: number) =>
      processStorageDeletion({
        ...job,
        id: `wait-${n}`,
        path: `uploads/owner/wait-${n}.png`,
      } as never)
    void waiting(1)
    let done: boolean | undefined
    void waiting(2).then((result) => {
      done = result
    })
    await vi.advanceTimersByTimeAsync(STORAGE_DELETION_SLOT_WAIT_MS + 1)
    expect(done).toBe(false)
    expect(storage.deleteFile).toHaveBeenCalledTimes(1)
    storage.deleteFile.mockReset()
  })

  it('still completes a deletion that answers', async () => {
    const { processStorageDeletion } = await import('@/lib/storage/deletion')
    storage.deleteFile.mockResolvedValueOnce(undefined)
    await expect(
      processStorageDeletion({
        ...job,
        id: 'job-5',
        path: 'uploads/owner/answers.png',
      } as never)
    ).resolves.toBe(true)
  })
})
