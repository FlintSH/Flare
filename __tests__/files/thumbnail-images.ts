import { crc32 } from 'node:zlib'
import sharp from 'sharp'

export const solid = (width: number, height: number, background = '#3366cc') =>
  sharp({ create: { width, height, channels: 3, background } })

export const animation = () =>
  Promise.all(
    ['#ff0000', '#00ff00', '#0000ff'].map((background) =>
      solid(64, 48, background).png().toBuffer()
    )
  ).then((frames) => sharp(frames, { join: { animated: true } }))

/** A PNG marked as an animation: an `acTL` chunk ahead of its pixels. */
export function asAnimatedPng(png: Buffer) {
  const body = Buffer.alloc(12)
  body.write('acTL', 0, 'latin1')
  // Two frames, played without end.
  body.writeUInt32BE(2, 4)
  const chunk = Buffer.alloc(20)
  chunk.writeUInt32BE(8, 0)
  body.copy(chunk, 4)
  chunk.writeUInt32BE(crc32(body), 16)
  // The signature and the header chunk come first.
  const header = 8 + 25
  return Buffer.concat([png.subarray(0, header), chunk, png.subarray(header)])
}
