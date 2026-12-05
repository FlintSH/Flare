import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import { Unreadable } from '@/lib/files/stored-image'
import { processImageOCRTask } from '@/lib/ocr/processor'

const mocks = vi.hoisted(() => ({
  modelUsable: vi.fn(() => true),
  ensure: vi.fn(),
  ocrEnabled: true,
  findUnique: vi.fn(),
  update: vi.fn(),
  updateMany: vi.fn(),
  executeRaw: vi.fn(),
  getStorageProvider: vi.fn(),
  getFileStream: vi.fn(),
  recognize: vi.fn(),
  applyPendingOcrTags: vi.fn(),
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    $executeRaw: mocks.executeRaw,
    file: {
      findUnique: mocks.findUnique,
      update: mocks.update,
      updateMany: mocks.updateMany,
    },
  },
}))
vi.mock('@/lib/config', () => ({
  getConfig: async () => ({
    settings: { general: { ocr: { enabled: mocks.ocrEnabled } } },
  }),
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: mocks.getStorageProvider,
}))
vi.mock('@/lib/ocr/model', () => ({
  OCR_MODEL: { id: 'pp-ocrv6-small' },
  ensureOcrModel: () => mocks.ensure(),
  ocrModelUsable: async () => mocks.modelUsable(),
}))
// Reads the stored bytes as the real one does, then the model's answer.
vi.mock('@/lib/ocr/recognizer', async () => {
  const { getStorageProvider } = await import('@/lib/storage')
  return {
    recognizeStoredImage: async (path: string) => {
      const stream = await (await getStorageProvider()).getFileStream(path)
      for await (const chunk of stream) void chunk
      return mocks.recognize()
    },
  }
})
vi.mock('@/lib/tags/ocr', () => ({
  applyPendingOcrTags: mocks.applyPendingOcrTags,
}))
vi.mock('@/lib/logger', () => ({
  loggers: { ocr: { info: vi.fn(), warn: vi.fn(), error: vi.fn() } },
}))

const recorded: Record<string, unknown>[] = []

beforeEach(() => {
  vi.resetAllMocks()
  recorded.length = 0
  configureAuditWriter(async (event) => {
    recorded.push(event)
  })
  mocks.findUnique.mockResolvedValue({ name: 'receipt.png', userId: 'owner-1' })
  mocks.getStorageProvider.mockResolvedValue({
    getFileStream: mocks.getFileStream,
  })
  mocks.getFileStream.mockImplementation(async () =>
    Readable.from([Buffer.from('fixture image')])
  )
  mocks.recognize.mockResolvedValue({
    text: ' private OCR receipt contents \n',
    confidence: 92.5,
    lines: 1,
  })
  mocks.update.mockResolvedValue({ id: 'file-1' })
  mocks.modelUsable.mockReturnValue(true)
  mocks.ensure.mockResolvedValue(undefined)
  mocks.ocrEnabled = true
})

describe('OCR audit lifecycle', () => {
  it('leaves the image unread while the model is not there to read it', async () => {
    mocks.modelUsable.mockReturnValue(false)
    expect(
      await processImageOCRTask({ fileId: 'file-1', filePath: 'a.png' })
    ).toEqual({
      success: false,
      error: 'The OCR model is not downloaded yet',
      waiting: true,
    })
    expect(mocks.update).not.toHaveBeenCalled()
    // Queued for the indexing worker, which reads it once the model is there.
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
    expect(mocks.executeRaw.mock.calls[0].join(' ')).toContain(
      '"ocrQueued" = true'
    )
    expect(mocks.executeRaw.mock.calls[0].at(-1)).toBe('file-1')
    expect(recorded).toEqual([])
  })

  it('queues nothing with background OCR off, where no worker would read it', async () => {
    mocks.ocrEnabled = false
    mocks.modelUsable.mockReturnValue(false)
    expect(
      await processImageOCRTask({ fileId: 'file-1', filePath: 'a.png' })
    ).toMatchObject({ success: false, waiting: true })
    expect(mocks.executeRaw).not.toHaveBeenCalled()
  })

  it('leaves the image unread and queued when the model download fails', async () => {
    mocks.ensure.mockRejectedValue(new Error('download failed'))
    expect(
      await processImageOCRTask({ fileId: 'file-1', filePath: 'a.png' })
    ).toMatchObject({ success: false, waiting: true })
    expect(mocks.update).not.toHaveBeenCalled()
    expect(mocks.executeRaw).toHaveBeenCalledTimes(1)
    expect(mocks.executeRaw.mock.calls[0].join(' ')).toContain(
      '"ocrQueued" = true'
    )
    expect(mocks.executeRaw.mock.calls[0].at(-1)).toBe('file-1')
    expect(recorded).toEqual([])
  })

  it('records named start/completion with aggregate confidence and text length, never recognized content', async () => {
    const result = await processImageOCRTask({
      fileId: 'file-1',
      filePath: 'private/storage/receipt.png',
    })
    expect(result).toMatchObject({
      success: true,
      confidence: 92.5,
      text: 'private OCR receipt contents',
    })
    expect(recorded).toEqual([
      expect.objectContaining({
        action: 'ocr.started',
        category: 'ocr',
        targetType: 'file',
        targetId: 'file-1',
        targetName: 'receipt.png',
        details: { ownerId: 'owner-1' },
      }),
      expect.objectContaining({
        action: 'ocr.completed',
        category: 'ocr',
        targetType: 'file',
        targetId: 'file-1',
        targetName: 'receipt.png',
        details: { confidence: 92.5, textLength: 28, model: 'pp-ocrv6-small' },
      }),
    ])
    expect(JSON.stringify(recorded)).not.toMatch(/private OCR|private\/storage/)
    expect(mocks.applyPendingOcrTags).toHaveBeenCalledWith('file-1')
  })

  it.each(['storage provider', 'storage stream', 'stream read', 'recognition'])(
    'records a named failure for %s errors without leaking raw exception messages',
    async (stage) => {
      const error = new Error('private provider credential or recognized text')
      if (stage === 'storage provider')
        mocks.getStorageProvider.mockRejectedValue(error)
      if (stage === 'storage stream')
        mocks.getFileStream.mockRejectedValue(error)
      if (stage === 'stream read')
        mocks.getFileStream.mockResolvedValue(
          Readable.from(
            (async function* () {
              yield Buffer.from('partial')
              throw error
            })()
          )
        )
      if (stage === 'recognition') mocks.recognize.mockRejectedValue(error)
      expect(
        await processImageOCRTask({
          fileId: 'file-1',
          filePath: 'private/storage/receipt.png',
        })
      ).toMatchObject({ success: false })
      expect(recorded.map((event) => event.action)).toEqual([
        'ocr.started',
        'ocr.failed',
      ])
      expect(recorded[1]).toMatchObject({
        outcome: 'failure',
        targetId: 'file-1',
        targetName: 'receipt.png',
        details: { reason: 'Image recognition or storage access failed' },
      })
      expect(JSON.stringify(recorded)).not.toMatch(
        /private provider|private\/storage|recognized text/
      )
      // Text an older model read stays: only an image without any is
      // marked as having none.
      expect(mocks.updateMany).toHaveBeenLastCalledWith({
        where: { id: 'file-1', ocrConfidence: null },
        data: { isOcrProcessed: true, ocrText: null },
      })
      expect(mocks.update).not.toHaveBeenCalled()
      expect(mocks.applyPendingOcrTags).not.toHaveBeenCalled()
      // It may pass, so the indexing worker is asked to try it again.
      expect(mocks.executeRaw).toHaveBeenCalledOnce()
      expect(mocks.executeRaw.mock.calls[0].at(-1)).toBe('file-1')
    }
  )

  it('leaves retrying its own failed readings to the indexing worker', async () => {
    // Pause may have taken the file off the queue meanwhile.
    mocks.recognize.mockRejectedValue(new Error('storage away'))
    expect(
      await processImageOCRTask({
        fileId: 'file-1',
        filePath: 'a.png',
        byIndexer: true,
      })
    ).toMatchObject({ success: false })
    expect(mocks.executeRaw).not.toHaveBeenCalled()
  })

  it('does not queue again an image that cannot be read at all', async () => {
    mocks.recognize.mockRejectedValue(new Unreadable('not an image'))
    expect(
      await processImageOCRTask({ fileId: 'file-1', filePath: 'a.png' })
    ).toMatchObject({ success: false, unreadable: true })
    expect(mocks.executeRaw).not.toHaveBeenCalled()
  })
})
