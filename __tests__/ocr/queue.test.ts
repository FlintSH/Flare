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
      where: { id: 'deleted-file', ocrText: null, ocrConfidence: null },
      data: {
        isOcrProcessed: true,
        ocrText: null,
        ocrConfidence: null,
      },
    })
    expect(mocks.update).not.toHaveBeenCalled()
  })
})
