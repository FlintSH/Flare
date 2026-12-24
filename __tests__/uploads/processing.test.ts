import { Readable } from 'node:stream'
import { beforeEach, describe, expect, it, vi } from 'vitest'

import { solid } from '../files/thumbnail-images'

const mocks = vi.hoisted(() => ({
  ocr: vi.fn(async () => undefined),
  poster: vi.fn(async () => null),
  expectThumbnail: vi.fn(),
  searchIndex: vi.fn(async () => undefined),
}))
vi.mock('@/lib/ocr', () => ({ ocrQueue: { add: mocks.ocr } }))
vi.mock('@/lib/files/video-poster', () => ({ videoPoster: mocks.poster }))
vi.mock('@/lib/files/thumbnail', () => ({
  expectThumbnail: mocks.expectThumbnail,
}))
vi.mock('@/lib/search/visual/indexer', () => ({
  queueUpload: mocks.searchIndex,
}))

const { enqueueUploadProcessing, prepareUpload } =
  await import('@/lib/uploads/finalize')

beforeEach(() => vi.clearAllMocks())

describe('work started once an upload is published', () => {
  it('makes a video’s frame right away, and reads no text from it', () => {
    const clip = {
      id: 'clip',
      path: 'uploads/a/clip.mp4',
      mimeType: 'video/mp4',
    }
    enqueueUploadProcessing(clip)
    expect(mocks.poster).toHaveBeenCalledExactlyOnceWith(clip)
    expect(mocks.ocr).not.toHaveBeenCalled()
    expect(mocks.searchIndex).toHaveBeenCalledExactlyOnceWith(clip)
  })

  it('reads text from an image and makes no frame', () => {
    enqueueUploadProcessing({
      id: 'photo',
      path: 'uploads/a/photo.png',
      mimeType: 'image/png',
    })
    expect(mocks.ocr).toHaveBeenCalledOnce()
    expect(mocks.poster).not.toHaveBeenCalled()
    expect(mocks.searchIndex).toHaveBeenCalledOnce()
  })

  it('makes no frame or search index of TypeScript saved as an MPEG stream', () => {
    enqueueUploadProcessing({
      id: 'code',
      name: 'index.ts',
      path: 'uploads/a/index.ts',
      mimeType: 'video/mp2t',
    })
    expect(mocks.poster).not.toHaveBeenCalled()
    expect(mocks.searchIndex).not.toHaveBeenCalled()
  })
})

describe('an upload about to be published', () => {
  it.each([
    ['session', 1],
    ['token', 0],
    ['upload-token', 0],
  ])(
    'sent with a %s starts the thumbnail worker %i times',
    async (credential, times) => {
      const png = await solid(64, 48).png().toBuffer()
      await prepareUpload({
        user: { credential },
        storage: { getFileStream: async () => Readable.from([png]) },
        mimeType: 'image/png',
        size: png.length,
        options: {},
      } as unknown as Parameters<typeof prepareUpload>[0])
      expect(mocks.expectThumbnail).toHaveBeenCalledTimes(times)
    }
  )
})
