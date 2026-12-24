import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest'

import { uploadActivity } from '@/lib/uploads/activity'
import {
  UploadFailure,
  type UploadOptions,
  type UploadResponse,
  isUploadPaused,
  uploadCancelled,
  uploadPaused,
} from '@/lib/uploads/client'
import {
  type TrayOutcome,
  type UploadTray,
  createUploadTray,
} from '@/lib/uploads/tray'

type Sending = {
  file: File
  options: UploadOptions
  signal?: AbortSignal
  progress: (bytes: number) => void
  succeed: () => void
  fail: (error: unknown) => void
}

/** A stand-in for the upload client whose uploads the test finishes. */
function fakeClient() {
  const sending: Sending[] = []
  const send = vi.fn(
    (
      file: File,
      options: UploadOptions,
      progress?: (bytes: number) => void,
      signal?: AbortSignal
    ) =>
      new Promise<UploadResponse>((resolve, reject) => {
        signal?.addEventListener('abort', () =>
          reject(
            isUploadPaused(signal.reason) ? uploadPaused() : uploadCancelled()
          )
        )
        sending.push({
          file,
          options,
          signal,
          progress: (bytes) => progress?.(bytes),
          succeed: () => resolve(response(file)),
          fail: reject,
        })
      })
  )
  const next = async () => {
    await vi.waitFor(() => expect(sending.length).toBeGreaterThan(0))
    return sending.shift()!
  }
  return { send, next, sending }
}

const response = (file: File): UploadResponse => ({
  id: `id-${file.name}`,
  url: `https://files.example/alice/${file.name}`,
  pageUrl: `https://files.example/alice/${file.name}`,
  name: file.name,
  size: file.size,
  type: file.type || 'application/octet-stream',
})
const file = (name: string, bytes = 10, type = 'text/plain') =>
  new File([new Uint8Array(bytes)], name, { type })

const PUBLIC: TrayOutcome = {
  visibility: 'PUBLIC',
  expires: null,
  password: false,
  folder: null,
}
const publicly = (options: UploadOptions = {}) => ({
  options,
  outcome: PUBLIC,
})
const settle = () => new Promise((resolve) => setTimeout(resolve, 0))

beforeEach(() => {
  vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {})
})
afterEach(() => {
  vi.restoreAllMocks()
})

describe('upload tray', () => {
  it('uploads multiple files concurrently up to the concurrency limit, each with its own settings', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 2 })
    tray.add(
      [file('a.txt'), file('b.txt')],
      100,
      publicly({ visibility: 'PUBLIC' })
    )
    tray.add([file('c.txt')], 100, publicly({ visibility: 'PRIVATE' }))

    const first = await client.next()
    const second = await client.next()
    expect([first.file.name, second.file.name]).toEqual(['a.txt', 'b.txt'])
    expect(client.sending).toHaveLength(0)

    first.succeed()
    const third = await client.next()
    expect(third.file.name).toBe('c.txt')
    expect(third.options.visibility).toBe('PRIVATE')
    second.succeed()
    third.succeed()

    await vi.waitFor(() =>
      expect(tray.getState().files.every((f) => f.status === 'done')).toBe(true)
    )
    expect(tray.getState().files.map((f) => f.result?.id)).toEqual([
      'id-a.txt',
      'id-b.txt',
      'id-c.txt',
    ])
  })

  it('puts files added while others are going in their batch, and later ones in a new one', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('a.txt')], 100, publicly())
    tray.add([file('b.txt')], 100, publicly())
    ;(await client.next()).succeed()
    ;(await client.next()).succeed()
    await vi.waitFor(() =>
      expect(tray.getState().files.every((f) => f.status === 'done')).toBe(true)
    )
    tray.add([file('c.txt')], 100, publicly())
    ;(await client.next()).succeed()
    await settle()
    expect(tray.getState().files.map((f) => f.batch)).toEqual([1, 1, 2])
    expect(tray.getState().batch).toBe(2)
  })

  it('refuses files over the limit and admits everything when maxSize is null', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send)
    const refused = tray.add(
      [file('big.bin', 500), file('ok.txt')],
      100,
      publicly()
    )
    expect(refused.map((f) => f.name)).toEqual(['big.bin'])
    expect(tray.getState().files.map((f) => f.name)).toEqual(['ok.txt'])

    const unlimited = tray.add([file('huge.bin', 5000)], null, publicly())
    expect(unlimited).toEqual([])
    expect(tray.getState().files.map((f) => f.name)).toEqual([
      'ok.txt',
      'huge.bin',
    ])
  })

  it('pauses and resumes individual files as well as the entire queue', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 2 })
    tray.add(
      [file('a.txt', 100), file('b.txt', 100), file('c.txt', 100)],
      null,
      publicly()
    )

    const first = await client.next()
    const second = await client.next()
    const aKey = tray.getState().files[0]!.key

    // Pause a single active file: slot frees immediately for c.txt.
    tray.pause(aKey)
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('paused')
    )
    const third = await client.next()
    expect(third.file.name).toBe('c.txt')

    // Pause the entire queue.
    tray.pauseAll()
    await vi.waitFor(() => {
      expect(tray.getState().pause.kind).toBe('user')
      expect(tray.getState().files.every((f) => f.status === 'paused')).toBe(
        true
      )
    })

    // Resume all: files start transferring again and finish cleanly.
    tray.resumeAll()
    expect(tray.getState().pause.kind).toBe('none')
    const r1 = await client.next()
    const r2 = await client.next()
    r1.succeed()
    r2.succeed()
    ;(await client.next()).succeed()
    await vi.waitFor(() =>
      expect(tray.getState().files.every((f) => f.status === 'done')).toBe(true)
    )
    expect(first.signal?.aborted).toBe(true)
    expect(second.signal?.aborted).toBe(true)
  })

  it('auto-pauses when offline and auto-resumes when back online', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('a.txt'), file('b.txt')], 100, publicly())
    await client.next()

    tray.setOffline(true)
    await vi.waitFor(() => {
      expect(tray.getState().pause.kind).toBe('offline')
      expect(tray.getState().files[0]!.status).toBe('paused')
    })

    tray.setOffline(false)
    expect(tray.getState().pause.kind).toBe('none')
    ;(await client.next()).succeed()
    ;(await client.next()).succeed()
    await vi.waitFor(() =>
      expect(tray.getState().files.every((f) => f.status === 'done')).toBe(true)
    )
  })

  it('stops at a fatal failure, pauses active siblings back to waiting, and resumes on retry', async () => {
    const client = fakeClient()
    const settled = vi.fn()
    const tray = createUploadTray(client.send, { concurrency: 2 })
    tray.onSettled(settled)
    tray.add([file('a.txt'), file('b.txt'), file('c.txt')], 100, publicly())
    const first = await client.next()
    await client.next()
    first.fail(new Error('Storage quota exceeded'))

    await vi.waitFor(() => {
      expect(tray.getState().pause).toMatchObject({
        kind: 'error',
        key: tray.getState().files[0]!.key,
      })
      expect(tray.getState().files.map((f) => [f.status, f.reason])).toEqual([
        ['failed', 'Storage quota exceeded'],
        ['waiting', undefined],
        ['waiting', undefined],
      ])
    })
    expect(settled).toHaveBeenCalledWith({
      uploaded: [],
      failure: { name: 'a.txt', reason: 'Storage quota exceeded' },
    })

    tray.retry(tray.getState().files[0]!.key)
    for (let i = 0; i < 3; i++) (await client.next()).succeed()
    await vi.waitFor(() =>
      expect(tray.getState().files.every((f) => f.status === 'done')).toBe(true)
    )
    expect(tray.getState().pause.kind).toBe('none')
  })

  it('goes on without a failed file once it is removed', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('a.txt'), file('b.txt')], 100, publicly())
    ;(await client.next()).fail(new Error('Nope'))
    await vi.waitFor(() => expect(tray.getState().pause.kind).toBe('error'))
    tray.remove(tray.getState().files[0]!.key)
    const next = await client.next()
    expect(next.file.name).toBe('b.txt')
  })

  it.each([
    ['retry', (tray, key) => tray.retry(key)],
    ['retryFailed', (tray) => tray.retryFailed()],
    ['remove', (tray, key) => tray.remove(key)],
    ['clear', (tray) => tray.clear()],
  ] satisfies [string, (tray: UploadTray, key: number) => void][])(
    'keeps a file you paused paused after %s',
    async (_name, act) => {
      const client = fakeClient()
      const tray = createUploadTray(client.send, { concurrency: 1 })
      tray.add([file('a.txt'), file('b.txt'), file('c.txt')], 100, publicly())
      const first = await client.next()
      const [failed, paused] = tray.getState().files
      tray.pause(paused!.key)
      first.fail(new Error('Network error occurred'))
      await vi.waitFor(() => expect(tray.getState().pause.kind).toBe('error'))
      act(tray, failed!.key)
      expect(tray.getState().pause.kind).toBe('none')
      await client.next()
      const status = () =>
        tray.getState().files.find(({ key }) => key === paused!.key)!.status
      expect(status()).toBe('paused')
    }
  )

  it('cancels the file being sent and goes on with the next', async () => {
    const client = fakeClient()
    const settled = vi.fn()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.onSettled(settled)
    tray.add([file('huge.mov'), file('b.txt')], 100, publicly())
    const first = await client.next()
    first.progress(4)
    await vi.waitFor(() =>
      expect(tray.getState().files[0]).toMatchObject({
        status: 'sending',
        progress: 40,
      })
    )
    tray.cancel(tray.getState().files[0]!.key)
    expect(first.signal?.aborted).toBe(true)
    const second = await client.next()
    expect(second.file.name).toBe('b.txt')
    expect(tray.getState().files.map((f) => f.name)).toEqual(['b.txt'])
    second.succeed()
    await vi.waitFor(() => expect(settled).toHaveBeenCalled())
    expect(settled.mock.calls[0]![0].failure).toBeUndefined()
  })

  it('cancels a waiting file without sending it', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('a.txt'), file('b.txt')], 100, publicly())
    const first = await client.next()
    tray.cancel(tray.getState().files[1]!.key)
    first.succeed()
    await settle()
    await settle()
    expect(client.send).toHaveBeenCalledTimes(1)
    expect(tray.getState().files.map((f) => f.name)).toEqual(['a.txt'])
  })

  it('keeps finishing links through individual and bulk pause or cancel', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('saved.txt'), file('pending.txt')], 100, publicly())
    const first = await client.next()
    first.progress(first.file.size)
    const key = tray.getState().files[0]!.key
    tray.pause(key)
    tray.cancel(key)
    tray.pauseAll()
    tray.cancelPending()
    expect(first.signal?.aborted).toBe(false)
    first.succeed()
    await settle()
    expect(tray.getState().files.map((f) => f.result?.name)).toEqual([
      'saved.txt',
    ])
  })

  it('cancels all remaining files while keeping already finished links', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add(
      [file('done.txt'), file('active.txt'), file('queued.txt')],
      100,
      publicly()
    )
    ;(await client.next()).succeed()
    await client.next()
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('done')
    )
    tray.cancelPending()
    await vi.waitFor(() =>
      expect(tray.getState().files.map((f) => f.name)).toEqual(['done.txt'])
    )
  })

  it('retries all retryable failed files while skipping final refusals', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('bad.bin'), file('a.txt'), file('b.txt')], 100, publicly())
    ;(await client.next()).fail(
      new UploadFailure('A file exceeds the upload size limit.', 413)
    )
    ;(await client.next()).fail(new UploadFailure('Temporary glitch', 400))
    ;(await client.next()).fail(new UploadFailure('Temporary glitch 2', 400))
    await vi.waitFor(() =>
      expect(tray.getState().files.every((f) => f.status === 'failed')).toBe(
        true
      )
    )
    tray.retryFailed()
    ;(await client.next()).succeed()
    ;(await client.next()).succeed()
    await vi.waitFor(() =>
      expect(tray.getState().files.map((f) => f.status)).toEqual([
        'failed',
        'done',
        'done',
      ])
    )
  })

  it('holds files while settings would fail, and sends them once they are fixed', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('a.txt')], 100, { held: 'Check the password.' })
    await settle()
    expect(client.send).not.toHaveBeenCalled()
    expect(tray.getState().files[0]).toMatchObject({
      status: 'held',
      reason: 'Check the password.',
    })
    tray.release({
      held: 'That folder is no longer available. Choose another.',
    })
    expect(tray.getState().files[0]!.reason).toMatch(/folder/)
    tray.release(publicly({ password: 'long enough secret' }))
    const sent = await client.next()
    expect(sent.options.password).toBe('long enough secret')
    expect(tray.getState().files[0]!.outcome).toEqual(PUBLIC)
  })

  it('clears finished files and leaves the ones still going', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('a.txt'), file('b.txt')], 100, publicly())
    ;(await client.next()).succeed()
    await client.next()
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('done')
    )
    tray.clear()
    expect(tray.getState().files.map((f) => f.name)).toEqual(['b.txt'])
  })

  it('reports progress to the progress card and lets it go when done', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, {
      concurrency: 1,
      progressFlushMs: 0,
    })
    tray.add([file('a.txt')], 100, publicly())
    const first = await client.next()
    first.progress(5)
    expect(uploadActivity.get()).toMatchObject({
      uploading: true,
      file: { name: 'a.txt', progress: 50 },
    })
    first.succeed()
    await vi.waitFor(() => expect(uploadActivity.get().uploading).toBe(false))
  })

  it('goes on past a file the server refuses on its own account', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('bad.exe'), file('b.txt')], 100, publicly())
    ;(await client.next()).fail(
      new UploadFailure('That file type is blocked.', 400)
    )
    const next = await client.next()
    expect(next.file.name).toBe('b.txt')
    expect(tray.getState().pause.kind).toBe('none')
    expect(tray.getState().files[0]).toMatchObject({
      status: 'failed',
      reason: 'That file type is blocked.',
    })
  })

  it('offers no second try for a refusal that would only repeat', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('big.bin'), file('b.txt')], 100, publicly())
    ;(await client.next()).fail(
      new UploadFailure('A file exceeds the upload size limit.', 413)
    )
    ;(await client.next()).fail(new UploadFailure('Upload interrupted.', 400))
    await vi.waitFor(() =>
      expect(tray.getState().files[1]!.status).toBe('failed')
    )
    const [big, other] = tray.getState().files
    expect(big!.final).toBe(true)
    expect(other!.final).toBe(false)
    tray.retry(big!.key)
    expect(tray.getState().files[0]!.status).not.toBe('failed')
    expect(tray.getState().files[0]!.final).toBeUndefined()
  })

  it.each([
    [new UploadFailure('This would exceed your storage quota.', 413), true],
    [new UploadFailure('Your role no longer allows this upload.', 403), true],
    [new UploadFailure('Upload could not be completed.', 500), true],
    [new Error('Network error occurred'), true],
    [new UploadFailure('Invalid filename.', 400), false],
    [new UploadFailure('A file exceeds the upload size limit.', 413), false],
  ])('pauses the line for %s: %s', async (error, pauses) => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('a.txt'), file('b.txt')], 100, publicly())
    ;(await client.next()).fail(error)
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('failed')
    )
    await settle()
    expect(tray.getState().pause.kind).toBe(pauses ? 'error' : 'none')
    expect(client.sending.length).toBe(pauses ? 0 : 1)
  })

  it('drops another account’s files when the tab changes hands', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.claim('alice')
    tray.add([file('a.txt'), file('b.txt')], 100, publicly())
    const first = await client.next()
    tray.claim('alice')
    expect(tray.getState().files).toHaveLength(2)
    tray.claim('bob')
    expect(first.signal?.aborted).toBe(true)
    expect(tray.getState().files).toHaveLength(0)
  })

  it('handles a 1,000-file folder batch with parallelism, keeps all 1,000 results, and avoids eager blob URLs', async () => {
    const createUrlSpy = vi.spyOn(URL, 'createObjectURL')
    let activeNow = 0
    let peakActive = 0
    const tray = createUploadTray(async (sent) => {
      activeNow++
      peakActive = Math.max(peakActive, activeNow)
      await Promise.resolve()
      activeNow--
      return response(sent)
    })

    const thousand = Array.from({ length: 1000 }, (_, i) => ({
      file: file(`img-${i}.png`, 20, 'image/png'),
      relativePath: `Trip/Day ${Math.floor(i / 250) + 1}/img-${i}.png`,
      options: { folderId: `folder-${Math.floor(i / 250) + 1}` },
    }))
    tray.addItems(thousand, null, {
      options: {},
      outcome: PUBLIC,
      rootFolder: { id: 'root-trip', name: 'Trip' },
    })

    await vi.waitFor(() =>
      expect(tray.getState().files.every((f) => f.status === 'done')).toBe(true)
    )
    expect(tray.getState().files).toHaveLength(1000)
    expect(tray.getState().batchRootFolder).toEqual({
      id: 'root-trip',
      name: 'Trip',
    })
    expect(tray.getState().files[0]!.folderPath).toBe('Trip/Day 1')
    expect(peakActive).toBe(6)
    expect(createUrlSpy).not.toHaveBeenCalled()
  })

  it('records a change made to a sent file', async () => {
    const tray = createUploadTray(async (sent) => response(sent))
    tray.add([file('a.txt')], 100, publicly())
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('done')
    )
    tray.amend(tray.getState().files[0]!.key, { visibility: 'PRIVATE' })
    expect(tray.getState().files[0]!.outcome?.visibility).toBe('PRIVATE')
  })

  it('names the failure that stopped the line, past one that didn’t', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('bad.exe'), file('b.txt'), file('c.txt')], 100, publicly())
    ;(await client.next()).fail(
      new UploadFailure('That file type is blocked.', 400)
    )
    ;(await client.next()).fail(new Error('Network error occurred'))
    await vi.waitFor(() => expect(tray.getState().pause.kind).toBe('error'))
    const [refused, lost] = tray.getState().files
    expect(tray.getState().pause).toMatchObject({ key: lost!.key })
    tray.retry(lost!.key)
    expect((await client.next()).file.name).toBe('b.txt')
    expect(tray.getState().files[0]).toMatchObject({
      key: refused!.key,
      status: 'failed',
    })
  })

  it('closes a batch once nothing in it waits, even with a refused file', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })
    tray.add([file('bad.exe')], 100, publicly())
    ;(await client.next()).fail(
      new UploadFailure('That file type is blocked.', 400)
    )
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('failed')
    )
    tray.add([file('later.txt')], 100, publicly())
    expect(tray.getState().files.map((f) => f.batch)).toEqual([1, 2])
  })

  it('preserves manual per-file and queue pauses across offline/online reconnects', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 2 })
    tray.add([file('manual.bin'), file('auto.bin')], 100, publicly())

    const first = await client.next()
    const second = await client.next()
    expect(first.file.name).toBe('manual.bin')
    expect(second.file.name).toBe('auto.bin')

    // User explicitly pauses manual.bin while auto.bin keeps running.
    const manualKey = tray.getState().files[0]!.key
    tray.pause(manualKey)
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('paused')
    )

    // Connection drops, then returns: only auto.bin resumes; manual.bin stays paused.
    tray.setOffline(true)
    await vi.waitFor(() => expect(tray.getState().pause.kind).toBe('offline'))
    tray.setOffline(false)

    const resumed = await client.next()
    expect(resumed.file.name).toBe('auto.bin')
    expect(tray.getState().files[0]!.status).toBe('paused')

    // If the user explicitly paused the whole queue, offline/online does not unpause it.
    tray.pauseAll()
    await vi.waitFor(() =>
      expect(tray.getState().files.every((f) => f.status === 'paused')).toBe(
        true
      )
    )
    tray.setOffline(true)
    tray.setOffline(false)
    expect(tray.getState().pause.kind).toBe('user')
    expect(tray.getState().files.every((f) => f.status === 'paused')).toBe(true)
  })

  it('advances activityId only when work starts or restarts, not on remove/forget/clear', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 2 })
    expect(tray.getState().activityId).toBe(0)

    tray.add([file('one.txt'), file('two.txt')], 100, publicly())
    const afterAdd = tray.getState().activityId
    expect(afterAdd).toBeGreaterThan(0)

    const first = await client.next()
    const second = await client.next()
    first.succeed()
    second.fail(new UploadFailure('Server busy.', 503))

    await vi.waitFor(() => {
      const statuses = tray.getState().files.map((f) => f.status)
      expect(statuses).toEqual(['done', 'failed'])
    })

    // Forgetting a deleted file or removing a row does not bump activityId.
    tray.forgetFile('id-one.txt')
    expect(tray.getState().activityId).toBe(afterAdd)

    // Retrying a failed file bumps activityId so a dismissed dock reopens.
    const failedKey = tray.getState().files[0]!.key
    tray.retry(failedKey)
    const afterRetry = tray.getState().activityId
    expect(afterRetry).toBeGreaterThan(afterAdd)

    const retried = await client.next()
    retried.succeed()
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('done')
    )

    tray.clear()
    expect(tray.getState().activityId).toBe(afterRetry)
  })

  it('promotes earlier-batch retries into the active batch so the dock shows progress and outcome', async () => {
    const client = fakeClient()
    const tray = createUploadTray(client.send, { concurrency: 1 })

    // Batch 1: one file fails with a per-file retryable error (non-line-stopping).
    tray.add([file('older.bin')], 100, publicly())
    ;(await client.next()).fail(new UploadFailure('Temporary glitch.', 400))
    await vi.waitFor(() =>
      expect(tray.getState().files[0]!.status).toBe('failed')
    )
    const olderKey = tray.getState().files[0]!.key

    // Batch 2: succeeds, pushing older.bin into an earlier batch.
    tray.add([file('newer.txt')], 100, publicly())
    ;(await client.next()).succeed()
    await vi.waitFor(() =>
      expect(tray.getState().files[1]!.status).toBe('done')
    )
    const batchBeforeRetry = tray.getState().batch
    expect(tray.getState().files[0]!.batch).toBeLessThan(batchBeforeRetry)

    // Retrying older.bin promotes it into a new active batch so it is visible in newest.
    tray.retry(olderKey)
    const stateWhileRetrying = tray.getState()
    const promoted = stateWhileRetrying.files.find((f) => f.key === olderKey)!
    expect(stateWhileRetrying.batch).toBeGreaterThan(batchBeforeRetry)
    expect(promoted.batch).toBe(stateWhileRetrying.batch)
    expect(promoted.status).toBe('sending')

    ;(await client.next()).succeed()
    await vi.waitFor(() => {
      const finished = tray.getState().files.find((f) => f.key === olderKey)!
      expect(finished.status).toBe('done')
      expect(finished.batch).toBe(tray.getState().batch)
    })
  })
})
