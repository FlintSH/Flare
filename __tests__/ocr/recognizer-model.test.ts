import { Readable } from 'node:stream'
import sharp from 'sharp'
import { afterAll, describe, expect, it, vi } from 'vitest'

// The real model, in a directory that holds its files. Skipped without one:
// CI doesn't download it.
const directory = process.env.FLARE_OCR_MODEL_TEST_DIR
const suite = directory ? describe : describe.skip

vi.setConfig({ testTimeout: 60_000 })

const image = vi.hoisted(() => ({ bytes: Buffer.alloc(0) }))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => ({
    getFileSize: async () => image.bytes.length,
    getFileStream: async () => Readable.from([image.bytes]),
  }),
}))

async function render(lines: string[], rotate = 0) {
  const svg = `<svg xmlns="http://www.w3.org/2000/svg" width="900" height="${60 + lines.length * 48}">
    <rect width="100%" height="100%" fill="#1e1e2e"/>
    ${lines
      .map(
        (line, index) =>
          `<text x="30" y="${60 + index * 48}" font-family="DejaVu Sans" font-size="28" fill="#cdd6f4">${line}</text>`
      )
      .join('')}
  </svg>`
  return sharp(Buffer.from(svg))
    .rotate(rotate, { background: '#1e1e2e' })
    .png()
    .toBuffer()
}

suite('OCR with the real model', () => {
  afterAll(() => vi.unstubAllEnvs())

  it('reads light text on a dark background, line by line', async () => {
    vi.stubEnv('FLARE_OCR_MODEL_DIR', directory!)
    const { recognizeStoredImage } = await import('@/lib/ocr/recognizer')
    image.bytes = await render([
      'Quarterly storage report',
      'Total stored: 2.4 TB across 18,402 files',
    ])
    const found: number[] = []
    const result = await recognizeStoredImage('fixture.png', (lines) =>
      found.push(lines)
    )
    expect(result.text).toBe(
      'Quarterly storage report\nTotal stored: 2.4 TB across 18,402 files'
    )
    expect(result.lines).toBe(2)
    expect(found).toEqual([2])
    expect(result.confidence).toBeGreaterThan(90)
  })

  it('reads a tilted photo of text', async () => {
    const { recognizeStoredImage } = await import('@/lib/ocr/recognizer')
    image.bytes = await render(['Summer night market', 'Friday 7 pm'], 6)
    const result = await recognizeStoredImage('fixture.png')
    expect(result.text.toLowerCase()).toContain('summer night market')
    expect(result.text.toLowerCase()).toContain('friday 7 pm')
  })

  it('answers no text for a picture without any', async () => {
    const { recognizeStoredImage } = await import('@/lib/ocr/recognizer')
    image.bytes = await sharp({
      create: { width: 300, height: 200, channels: 3, background: '#3b82f6' },
    })
      .png()
      .toBuffer()
    expect(await recognizeStoredImage('fixture.png')).toEqual({
      text: '',
      confidence: 0,
      lines: 0,
    })
  })
})
