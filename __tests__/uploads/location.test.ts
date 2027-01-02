import { Readable } from 'node:stream'
import { deflateSync } from 'node:zlib'
import sharp from 'sharp'
import { describe, expect, it, vi } from 'vitest'

import type { StorageProvider } from '@/lib/storage'
import type { StoredEdit } from '@/lib/storage/types'
import { readUploadPreferences } from '@/lib/uploads/location/preference'
import {
  LocationFilter,
  removeStoredLocation,
} from '@/lib/uploads/location/remove'

const yes = async () => true

/** As an upload arrives: in pieces that fit nothing in the file. */
async function onTheWay(
  file: Buffer,
  { wanted = yes, piece = 777 }: { wanted?: typeof yes; piece?: number } = {}
) {
  const filter = new LocationFilter(wanted)
  const pieces: Buffer[] = []
  for (let at = 0; at < file.length; at += piece)
    pieces.push(Buffer.from(file.subarray(at, at + piece)))
  const out: Buffer[] = []
  for await (const chunk of Readable.from(pieces).pipe(filter)) out.push(chunk)
  return { bytes: Buffer.concat(out), complete: filter.complete }
}

/** As a file sent in parts: once it is stored. */
async function onceStored(file: Buffer, wanted = yes) {
  const bytes = Buffer.from(file)
  const getFileStream = vi.fn(
    async (_path: string, { start, end }: { start: number; end: number }) =>
      Readable.from(
        (function* () {
          for (let at = start; at <= end; at += 65_536)
            yield Buffer.from(file.subarray(at, Math.min(at + 65_536, end + 1)))
        })()
      )
  )
  const overwrite = vi.fn(
    async (_path: string, { edits }: { edits: StoredEdit[] }) => {
      for (const edit of edits) edit.bytes.copy(bytes, edit.at)
    }
  )
  await removeStoredLocation(
    { getFileStream, overwrite } as unknown as StorageProvider,
    { filePath: 'uploads/a/b/c', mimeType: 'image/jpeg', size: file.length },
    wanted
  )
  return { bytes, getFileStream, overwrite }
}

const PLACE = {
  IFD0: { Model: 'Testcam' },
  IFD3: {
    GPSLatitudeRef: 'N',
    GPSLatitude: '51/1 30/1 3230/100',
    GPSLongitudeRef: 'W',
    GPSLongitude: '0/1 7/1 1234/100',
  },
}
const packet = (place: string) =>
  `<x:xmpmeta xmlns:x="adobe:ns:meta/"><rdf:RDF xmlns:rdf="http://www.w3.org/1999/02/22-rdf-syntax-ns#"><rdf:Description xmlns:exif="http://ns.adobe.com/exif/1.0/" xmlns:dc="http://purl.org/dc/elements/1.1/" dc:format="kept"${place}</rdf:Description></rdf:RDF></x:xmpmeta>`
const XMP = packet(
  ' exif:GPSLatitude="51,30.5N"><exif:GPSLongitude>0,7.2W</exif:GPSLongitude>'
)
const photo = () =>
  sharp({
    create: { width: 64, height: 48, channels: 3, background: '#467' },
  })
    .withExif(PLACE)
    .withXmp(XMP)
    .withMetadata({ orientation: 6 })

// The TIFF tag of the GPS directory, in either byte order.
const hasGps = (exif: Buffer) =>
  exif.includes(Buffer.from([0x25, 0x88, 4, 0])) ||
  exif.includes(Buffer.from([0x88, 0x25, 0, 4]))

const box = (type: string, ...content: (Buffer | string)[]) => {
  const body = Buffer.concat(
    content.map((part) =>
      typeof part === 'string' ? Buffer.from(part, 'latin1') : part
    )
  )
  const head = Buffer.alloc(8)
  head.writeUInt32BE(body.length + 8)
  head.write(type, 4, 'latin1')
  return Buffer.concat([head, body])
}
const u32 = (value: number) => {
  const bytes = Buffer.alloc(4)
  bytes.writeUInt32BE(value)
  return bytes
}
const COORDINATES = '+51.5090-000.1202/'
const ANDROID = box(
  'udta',
  box('\xa9xyz', '\0\x12\x15\xc7', COORDINATES),
  box('\xa9nam', '\0\x04\x15\xc7Name')
)
const APPLE = box(
  'meta',
  box('hdlr', '\0\0\0\0\0\0\0\0mdta', Buffer.alloc(12)),
  box(
    'keys',
    u32(0),
    u32(2),
    box('mdta', 'com.apple.quicktime.location.ISO6709'),
    box('mdta', 'com.apple.quicktime.model')
  ),
  box(
    'ilst',
    box('\0\0\0\x01', box('data', u32(1), u32(0), COORDINATES)),
    box('\0\0\0\x02', box('data', u32(1), u32(0), 'iPhone'))
  )
)
const FTYP = box('ftyp', 'isom', u32(512), 'isommp42')
const chunk = (type: string, data: Buffer | string) => {
  const bytes = Buffer.concat([box(type, data), u32(0)])
  bytes.writeUInt32BE(data.length)
  return bytes
}
const pngOf = (...chunks: Buffer[]) =>
  Buffer.concat([Buffer.from('\x89PNG\r\n\x1a\n', 'latin1'), ...chunks])
/** A TIFF directory entry of any type and count. */
const entry = (tag: number, type: number, count: number, value: number) => {
  const bytes = Buffer.alloc(12)
  bytes.writeUInt16BE(tag)
  bytes.writeUInt16BE(type, 2)
  bytes.writeUInt32BE(count, 4)
  bytes.writeUInt32BE(value, 8)
  return bytes
}
const u16 = (value: number) => u32(value).subarray(2)
const video = (tags: Buffer, picture = 3000) =>
  Buffer.concat([
    FTYP,
    box('mdat', Buffer.alloc(picture, 7)),
    box('moov', box('mvhd', Buffer.alloc(100)), tags),
  ])

describe('removing the location', () => {
  it.each(['jpeg', 'png', 'webp', 'avif'] as const)(
    'takes it out of a %s and leaves the rest as it was',
    async (format) => {
      const file = await photo()[format]().toBuffer()
      const before = await sharp(file).metadata()
      expect(hasGps(before.exif!)).toBe(true)
      expect(before.xmp!.toString()).toContain('51,30.5N')

      const { bytes, complete } = await onTheWay(file)
      expect(complete).toBe(true)
      expect(bytes).toHaveLength(file.length)
      const after = await sharp(bytes).metadata()
      expect(hasGps(after.exif!)).toBe(false)
      expect(after.exif!.toString('latin1')).toContain('Testcam')
      expect(after.orientation).toBe(before.orientation)
      expect(after.xmp?.toString() ?? '').not.toMatch(/51,30|0,7\.2W/)
      // A PNG keeps it packed, where it can only go as a whole.
      if (format !== 'png')
        expect(after.xmp!.toString()).toContain('dc:format="kept"')
      expect(await sharp(bytes).raw().toBuffer()).toEqual(
        await sharp(file).raw().toBuffer()
      )
      expect((await onceStored(file)).bytes).toEqual(bytes)
    }
  )

  it('removes it from a packed text in a PNG whose checksums still hold', async () => {
    const png = await photo().png().toBuffer()
    const packed = Buffer.concat([
      Buffer.from('XML:com.adobe.xmp\0\x01\0en\0\0'),
      deflateSync(XMP),
    ])
    const file = Buffer.concat([
      png.subarray(0, -12),
      chunk('iTXt', packed),
      png.subarray(-12),
    ])
    const { bytes } = await onTheWay(file)
    expect(bytes).toHaveLength(file.length)
    expect(bytes.includes('XML:com.adobe.xmp')).toBe(false)
    await expect(
      sharp(bytes, { failOn: 'warning' }).raw().toBuffer()
    ).resolves.toBeTruthy()
  })

  it.each([
    ['plain', false],
    ['packed', true],
  ])('takes out a raw EXIF profile, %s', async (_name, packed) => {
    const { exif } = await sharp(await photo().jpeg().toBuffer()).metadata()
    const text = `\nexif\n    ${exif!.length}\n${exif!.toString('hex').replace(/.{72}/g, '$&\n')}\n`
    const name = 'Raw profile type exif\0'
    const file = pngOf(
      packed
        ? chunk(
            'zTXt',
            Buffer.concat([Buffer.from(name + '\0'), deflateSync(text)])
          )
        : chunk('tEXt', name + text)
    )
    const { bytes } = await onTheWay(file)
    expect(bytes).toHaveLength(file.length)
    expect(bytes.includes('Raw profile')).toBe(false)
  })

  it('takes it out of the XMP that Adobe adds to a video', async () => {
    const uuid = Buffer.from('be7acfcb97a942e89c71999491e3afac', 'hex')
    const file = Buffer.concat([
      video(box('udta', box('XMP_', XMP))),
      box('uuid', uuid, XMP),
    ])
    const { bytes } = await onTheWay(file)
    expect(bytes).toHaveLength(file.length)
    expect(bytes.toString()).not.toMatch(/51,30|0,7\.2W/)
    expect(bytes.toString().match(/dc:format="kept"/g)).toHaveLength(2)
  })

  describe('in XMP that is written another way', () => {
    const xmpIn = (bytes: Buffer) =>
      Buffer.concat([
        Buffer.from('\xff\xd8\xff\xe1', 'latin1'),
        u16(bytes.length + 31),
        Buffer.from('http://ns.adobe.com/xap/1.0/\0'),
        bytes,
        Buffer.from('\xff\xd9', 'latin1'),
      ])

    it.each([
      ['in CDATA', '<exif:GPSLatitude><![CDATA[51,30.5N]]></exif:GPSLatitude>'],
      [
        'with a comment in it',
        '<exif:GPSLatitude>51,<!-- north -->30.5N</exif:GPSLatitude>',
      ],
      [
        'as a value with elements of its own',
        '<exif:GPSLatitude rdf:parseType="Resource"><rdf:value>51,30.5N</rdf:value><exif:GPSNote>51,30</exif:GPSNote></exif:GPSLatitude >',
      ],
      [
        'as an attribute inside one',
        '<exif:GPSLatitude><rdf:Description exif:GPSLatitude="51,30.5N"/></exif:GPSLatitude>',
      ],
      [
        'as an empty element with attributes',
        '<exif:GPSLatitude dc:note="a>b" rdf:value="51,30.5N"/>',
      ],
      [
        'without a prefix',
        '<GPSLatitude xmlns="http://ns.adobe.com/exif/1.0/">51,30.5N</GPSLatitude>',
      ],
    ])('finds a value %s', async (_name, element) => {
      const text = packet(`>${element}<dc:title>kept too</dc:title>`)
      const { bytes } = await onTheWay(xmpIn(Buffer.from(text)))
      expect(bytes).toEqual(
        xmpIn(Buffer.from(text.replace(element, ' '.repeat(element.length))))
      )
    })

    const wide = (text: string, width: number, little: boolean) =>
      Buffer.concat(
        Array.from(text, (letter) => {
          const bytes = Buffer.alloc(width)
          if (little) bytes.writeUIntLE(letter.codePointAt(0)!, 0, width)
          else bytes.writeUIntBE(letter.codePointAt(0)!, 0, width)
          return bytes
        })
      )
    it.each([
      ['UTF-16, little end first', 2, true],
      ['UTF-16, big end first', 2, false],
      ['UTF-32, little end first', 4, true],
      ['UTF-32, big end first', 4, false],
    ])('finds it in %s', async (_name, width, little) => {
      const attribute = ' exif:GPSLatitude="51,30.5N"'
      const element =
        '<exif:GPSAreaInformation>東京 ‼</exif:GPSAreaInformation>'
      const text = packet(
        `${attribute}>${element}<dc:title>東京 kept</dc:title>`
      )
      const without = [attribute, element].reduce(
        (left, place) => left.replace(place, ' '.repeat(place.length)),
        text
      )
      const { bytes } = await onTheWay(xmpIn(wide(text, width, little)))
      expect(bytes).toEqual(xmpIn(wide(without, width, little)))
    })
  })

  it.each([
    ['Android', ANDROID, 'Name'],
    ['Apple', APPLE, 'iPhone'],
  ])('takes it out of a video from %s', async (_name, tags, kept) => {
    const file = video(tags)
    const { bytes } = await onTheWay(file)
    expect(bytes).toHaveLength(file.length)
    expect(bytes.includes(COORDINATES)).toBe(false)
    expect(bytes.includes(kept)).toBe(true)
  })

  it('looks behind the picture, where phones put a video or a second photo', async () => {
    const jpeg = await photo().jpeg().toBuffer()
    const file = Buffer.concat([jpeg, jpeg, video(ANDROID)])
    const { bytes } = await onTheWay(file)
    expect(bytes).toHaveLength(file.length)
    expect(hasGps(bytes)).toBe(false)
    expect(bytes.includes(COORDINATES)).toBe(false)
  })

  it('skips the picture of a long stored video', async () => {
    const file = video(ANDROID, 20 * 1024 * 1024)
    const { bytes, getFileStream } = await onceStored(file)
    expect(bytes.includes(COORDINATES)).toBe(false)
    expect(getFileStream.mock.calls.map(([, { start }]) => start)).toEqual([
      0,
      FTYP.length + 8 + 20 * 1024 * 1024,
    ])
  })

  describe('in a HEIC, whose index says where its EXIF is', () => {
    const exifOf = async () =>
      Buffer.concat([
        u32(0),
        (
          await sharp(await photo().jpeg().toBuffer()).metadata()
        ).exif!.subarray(6),
      ])
    const index = (at: number, length: number, times = 1) =>
      box(
        'meta',
        u32(0),
        box(
          'iinf',
          u32(0),
          '\0\x01',
          box('infe', '\x02\0\0\0', '\0\x01', '\0\0', 'Exif\0')
        ),
        box(
          'iloc',
          u32(0),
          '\x44\0',
          u16(times),
          ...Array.from({ length: times }, () =>
            Buffer.concat([u16(1), u16(0), u16(1), u32(at), u32(length)])
          )
        )
      )

    it('has a file checked once stored when that index comes last', async () => {
      const exif = await exifOf()
      const file = Buffer.concat([
        FTYP,
        box('mdat', exif),
        index(FTYP.length + 8, exif.length),
      ])
      expect((await onTheWay(file)).complete).toBe(false)
      expect(hasGps((await onceStored(file)).bytes)).toBe(false)
    })

    it('looks behind the index of a moving picture', async () => {
      const exif = await exifOf()
      const moov = box('moov', box('mvhd', Buffer.alloc(100)))
      const before = FTYP.length + index(0, 0).length + moov.length + 8
      const file = Buffer.concat([
        FTYP,
        index(before, exif.length),
        moov,
        box('mdat', exif),
      ])
      const { bytes, complete } = await onTheWay(file)
      expect(complete).toBe(true)
      expect(hasGps(bytes)).toBe(false)
    })

    it('reads a place once however often it is listed', async () => {
      const exif = await exifOf()
      const file = Buffer.concat([
        FTYP,
        box('mdat', exif),
        index(FTYP.length + 8, exif.length, 5000),
      ])
      const { bytes, overwrite } = await onceStored(file)
      expect(hasGps(bytes)).toBe(false)
      expect(overwrite.mock.calls[0][1].edits).toHaveLength(1)
    })
  })

  it('leaves it for an account that wants it kept', async () => {
    const wanted = vi.fn(async () => false)
    const file = await photo().jpeg().toBuffer()
    expect((await onTheWay(file, { wanted })).bytes).toEqual(file)
    const stored = await onceStored(file, wanted)
    expect(stored.overwrite).not.toHaveBeenCalled()
    expect(wanted).toHaveBeenCalledTimes(2)
  })

  it('asks once about a file with several', async () => {
    const wanted = vi.fn(yes)
    const jpeg = await photo().jpeg().toBuffer()
    const file = Buffer.concat([jpeg, jpeg, jpeg])
    expect(hasGps((await onTheWay(file, { wanted })).bytes)).toBe(false)
    expect(wanted).toHaveBeenCalledTimes(1)
  })

  it('asks about the account only for a file with a location', async () => {
    const wanted = vi.fn(yes)
    for (const file of [
      await sharp(await photo().jpeg().toBuffer())
        .png()
        .toBuffer(),
      Buffer.from('exif:GPSLatitude="51,30.5N" in a text file'),
      Buffer.alloc(0),
    ]) {
      expect((await onTheWay(file, { wanted })).bytes).toEqual(file)
      expect((await onceStored(file, wanted)).overwrite).not.toHaveBeenCalled()
    }
    expect(wanted).not.toHaveBeenCalled()
  })

  it('passes on files that are cut off or broken', async () => {
    const file = await photo().jpeg().toBuffer()
    for (let length = 0; length < 700; length += 7) {
      const cut = file.subarray(0, length)
      expect((await onTheWay(cut, { piece: 50 })).bytes).toHaveLength(length)
      const broken = Buffer.from(file).fill(255, length, length + 9)
      expect((await onTheWay(broken)).bytes).toHaveLength(file.length)
    }
  })

  describe('a file made to waste time', () => {
    const MiB = 1024 * 1024
    const TIFF = Buffer.from('MM\0\x2a\0\0\0\x08', 'latin1')
    const many = (count: number, each: Buffer) =>
      Buffer.alloc(each.length * count, each)
    const segment = Buffer.concat([
      Buffer.from('\xff\xe1\0\x08Exif\0\0', 'latin1'),
    ])

    it.each<[string, () => Buffer]>([
      ...[
        '<a:GPSx>',
        '<a:GPSx "',
        '</a:GPSx ',
        '<a:GPSx> a:GPSy="1"</a:GPSy>',
        ' a:GPSx="',
        " a:GPSx='",
        'aaaa:',
      ].map((text): [string, () => Buffer] => [
        `repeats ${text}`,
        () =>
          pngOf(
            chunk('iTXt', 'XML:com.adobe.xmp\0\0\0\0\0' + text.repeat(200_000))
          ),
      ]),
      [
        'points at one GPS directory over and over',
        () => {
          const gps = 10 + 60_000 * 12
          return pngOf(
            chunk(
              'eXIf',
              Buffer.concat([
                TIFF,
                u16(60_000),
                many(60_000, entry(0x8825, 4, 1, gps)),
                u16(60_000),
                many(60_000, entry(2, 1, 700_000, 8)),
              ])
            )
          )
        },
      ],
      [
        'points at one XMP packet over and over',
        () =>
          pngOf(
            chunk(
              'eXIf',
              Buffer.concat([
                TIFF,
                u16(5000),
                many(5000, entry(0x02bc, 1, 7 * MiB, 10)),
                Buffer.alloc(8 * MiB - 70_000, ' a:GPSx='),
              ])
            )
          ),
      ],
      [
        'unpacks to far more than it is',
        () => {
          const text = Buffer.concat([
            Buffer.from('XML:com.adobe.xmp\0\0'),
            deflateSync(Buffer.alloc(8 * MiB, ' a:GPSx=')),
          ])
          return pngOf(
            ...Array.from({ length: 300 }, () => chunk('zTXt', text))
          )
        },
      ],
      [
        'has thousands of pieces behind the picture',
        () =>
          Buffer.concat([
            Buffer.from('\xff\xd8\xff\xd9', 'latin1'),
            many(400_000, segment),
          ]),
      ],
      [
        'is padded throughout',
        () => Buffer.alloc(8 * MiB, 255).fill(216, 1, 2),
      ],
      [
        'has boxes that reach out of the one they are in',
        () => {
          const claim = box('udta')
          claim.writeUInt32BE(7 * MiB)
          return Buffer.concat([
            FTYP,
            many(1900, box('trak', claim)),
            Buffer.alloc(8 * MiB),
          ])
        },
      ],
    ])('takes no longer when it %s', async (_name, make) => {
      const file = make()
      const started = performance.now()
      expect((await onTheWay(file, { piece: 65_536 })).bytes).toHaveLength(
        file.length
      )
      await onceStored(file)
      expect(performance.now() - started).toBeLessThan(5000)
    })

    it('is refused when it has more locations than can wait', async () => {
      const text = chunk('tEXt', 'exif:GPSLatitude\x0051/1')
      await expect(onceStored(pngOf(many(2001, text)))).rejects.toThrow(
        'couldn’t take the location out'
      )
    })
  })

  it('fails the upload rather than keep a location it may not', async () => {
    const filter = new LocationFilter(async () => {
      throw new Error('database away')
    })
    const sent = Readable.from([await photo().jpeg().toBuffer()]).pipe(filter)
    await expect(sent.toArray()).rejects.toThrow('database away')
  })
})

it('is on unless the account switched it off', () => {
  for (const unset of [undefined, null, {}, { uploads: 'broken' }])
    expect(readUploadPreferences(unset)).toEqual({ removeLocation: true })
  expect(
    readUploadPreferences({ uploads: { removeLocation: false }, embed: {} })
  ).toEqual({ removeLocation: false })
})
