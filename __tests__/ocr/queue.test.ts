import { beforeEach, describe, expect, it, vi } from 'vitest'

const mocks = vi.hoisted(() => ({
  ocrEnabled: true,
  updateMany: vi.fn(),
  update: vi.fn(),
  processImageOCRTask: vi.fn(),
}))

vi.mock('@/lib/config', () => ({
  getConfig: async () => ({
    settings: { general: { ocr: { enabled: mocks.ocrEnabled } } },
  }),
}))

vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    file: {
      updateMany: mocks.updateMany,
      update: mocks.update,
    },
  },
}))

vi.mock('@/lib/ocr/processor', () => ({
  processImageOCRTask: mocks.processImageOCRTask,
}))

async function freshQueue() {
  delete (globalThis as Record<PropertyKey, unknown>)[
    Symbol.for('flare.ocr.queue')
  ]
  vi.resetModules()
  return (await import('@/lib/ocr/queue')).ocrQueue
}

beforeEach(() => {
  vi.resetAllMocks()
  mocks.ocrEnabled = true
  mocks.updateMany.mockResolvedValue({ count: 0 })
})

describe('OCRQueue resilience', () => {
  it('uses updateMany when OCR is disabled so a concurrently deleted file does not throw P2025', async () => {
    mocks.ocrEnabled = false
    const queue = await freshQueue()

    await expect(
      queue.add({ fileId: 'deleted-file', filePath: 'uploads/deleted.png' })
    ).resolves.toBeUndefined()

    expect(mocks.updateMany).toHaveBeenCalledWith({
      where: { id: 'deleted-file' },
      data: {
        isOcrProcessed: true,
        ocrText: null,
        ocrConfidence: null,
      },
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })

  it('still joins in-flight work if charge.refund rejects after a concurrent enqueue', async () => {
    const queue = await freshQueue()
    let finish!: (value: {
      success: boolean
      text: string
      confidence: number
    }) => void
    mocks.processImageOCRTask.mockImplementation(
      () =>
        new Promise((resolve) => {
          finish = resolve
        })
    )

    const refund = vi.fn(async () => {
      throw new Error('rate-limit store unavailable')
    })

    const outcomePromise = queue.request(
      { fileId: 'file-race', filePath: 'uploads/race.png' },
      {
        admit: async () => {
          await queue.add(
            { fileId: 'file-race', filePath: 'uploads/race.png' },
            true
          )
          return { refund }
        },
      }
    )

    await vi.waitFor(() =>
      expect(mocks.processImageOCRTask).toHaveBeenCalledTimes(1)
    )
    finish({ success: true, text: 'hello', confidence: 99 })

    await expect(outcomePromise).resolves.toEqual({
      status: 'done',
      result: { success: true, text: 'hello', confidence: 99 },
    })
    expect(refund).toHaveBeenCalledTimes(1)
  })

  it('reads an image as whoever stored it, an agent included', async () => {
    const queue = await freshQueue()
    const { auditContext } = await import('@/lib/audit/context')
    const read = new Promise((resolve) =>
      mocks.processImageOCRTask.mockImplementation(async () => {
        resolve(auditContext.getStore())
        return { success: true, text: '', confidence: 0 }
      })
    )
    const who = {
      requestId: 'request',
      actorId: 'alex',
      actorName: 'Alex',
      tokenId: 'token',
      via: 'mcp' as const,
      agent: 'Claude',
      tool: 'create_upload_url',
    }
    await auditContext.run({ ...who, targetId: 'the upload' }, () =>
      queue.add({ fileId: 'file', filePath: 'uploads/file.png' })
    )
    await expect(read).resolves.toEqual(who)
  })
})
