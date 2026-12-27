import { cpSync, mkdtempSync, readFileSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import sharp from 'sharp'
import { afterAll, beforeAll, describe, expect, it, vi } from 'vitest'

import { StorageUnavailable, Unreadable } from '@/lib/files/stored-image'
import { recognizeStoredImage } from '@/lib/ocr/recognizer'

const files = vi.hoisted(() => new Map<string, Buffer>())

vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    getFileSize: async (path: string) => {
      const file = files.get(path)
      if (!file) throw new Error('missing')
      return file.length
    },
    getFileStream: async (path: string) =>
      Readable.from([files.get(path) as Buffer]),
  }),
}))

const blank = (width: number, height: number) =>
  sharp({
    create: { width, height, channels: 3, background: '#fff' },
    limitInputPixels: false,
  })

const svg = '<svg xmlns="http://www.w3.org/2000/svg"><text>words</text></svg>'

/** How the real OCR process answers for a file, with no model to load. */
const refusal = async (path: string) => {
  const error = await recognizeStoredImage(path).catch((reason) => reason)
  expect(error).toBeInstanceOf(Error)
  return error as Error
}

describe('images OCR refuses', () => {
  beforeAll(async () => {
    vi.stubEnv('FLARE_OCR_MODEL_DIR', '/nonexistent-model')
    const png = await blank(200, 200).png().toBuffer()
    files.set('fine.png', png)
    files.set('cut.png', png.subarray(0, 60))
    files.set('svg.png', Buffer.from(svg))
    files.set('prolog.png', Buffer.from(`<?xml version="1.0"?>${svg}`))
    files.set('text.png', Buffer.from('just some words\n'.repeat(50)))
    files.set('heavy.png', Buffer.concat([png, Buffer.alloc(65 * 1024 ** 2)]))
    files.set('huge.png', await blank(12_000, 12_000).png().toBuffer())
  })
  afterAll(() => {
    vi.unstubAllEnvs()
  })

  it.each([
    ['cut.png', 'The image could not be decoded'],
    ['huge.png', 'The image could not be decoded'],
    ['svg.png', 'Its contents are not an image'],
    ['prolog.png', 'Its contents are application/xml'],
    ['text.png', 'Its contents are not an image'],
    ['heavy.png', 'Larger than 64 MB'],
  ])('never reads %s again: %s', async (path, reason) => {
    const error = await refusal(path)
    expect(error).toBeInstanceOf(Unreadable)
    expect(error.message).toContain(reason)
  })

  it('leaves a file for later when storage or the model is away', async () => {
    expect(await refusal('gone.png')).toBeInstanceOf(StorageUnavailable)
    const noModel = await refusal('fine.png')
    expect(noModel).not.toBeInstanceOf(Unreadable)
    expect(noModel.message).toContain('/nonexistent-model')
  })
})

it('retries a failed model load and keeps concurrent OCR replies and progress separate', async () => {
  const folder = mkdtempSync(join(tmpdir(), 'flare-ocr-model-'))
  const fixtures = join(process.cwd(), 'scripts/docker/verify')
  try {
    // A fresh worker with an empty model directory. The tiny local ONNX
    // fixtures read coloured blocks as letters, without a model download.
    vi.stubEnv('FLARE_OCR_MODEL_DIR', folder)
    vi.resetModules()
    const { recognizeStoredImage: recognize } =
      await import('@/lib/ocr/recognizer')
    files.set('blocks.png', readFileSync(join(fixtures, 'samples/blocks.png')))
    files.set('blank.png', await blank(200, 200).png().toBuffer())
    await expect(recognize('blocks.png')).rejects.toThrow('detection.onnx')
    cpSync(join(fixtures, 'models/ocr'), folder, { recursive: true })

    const found: number[] = []
    const empty: number[] = []
    const [letters, white] = await Promise.all([
      recognize('blocks.png', (lines) => found.push(lines)),
      recognize('blank.png', (lines) => empty.push(lines)),
    ])
    expect(letters).toMatchObject({ text: 'FLARE', lines: 1 })
    expect(letters.confidence).toBeGreaterThan(50)
    expect(white).toEqual({ text: '', lines: 0, confidence: 0 })
    expect(found).toEqual([1])
    expect(empty).toEqual([0])
  } finally {
    vi.unstubAllEnvs()
    rmSync(folder, { recursive: true, force: true })
  }
})
