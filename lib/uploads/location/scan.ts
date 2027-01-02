import { crc32, inflateSync } from 'node:zlib'

/**
 * Finds where a photo or video says it was taken. Works on any file: what it
 * doesn't know, or can't make sense of, it leaves alone.
 *
 * The generator asks for bytes with `{ at, length }` and is handed them, fewer
 * at the end of the file. With `{ at, bytes }` it says what to put in place.
 * Replacements are as long as what they replace, so no offset in the file
 * moves. It asks front to back, except in files that keep their index last.
 */
export type Step =
  { at: number; length: number } | { at: number; bytes: Buffer }
type Scan<T = void> = Generator<Step, T, Buffer>

/** No camera writes more metadata than this in one piece. */
const MAX_BLOCK = 8 * 1024 * 1024
/** Containers in containers, and boxes in a row, in files made to waste time. */
const MAX_DEPTH = 4
const MAX_BOXES = 2000
const MAX_SEGMENTS = 10_000

const EXIF = 'Exif\0\0'
const XMP = 'http://ns.adobe.com/xap/1.0/\0'
const MORE_XMP = 'http://ns.adobe.com/xmp/extension/\0'
const PNG = '\x89PNG\r\n\x1a\n'

/** How to look through a file that starts like this; null for other formats. */
function scanFor(head: Buffer): (() => Scan) | null {
  const start = head.toString('latin1', 0, 12)
  if (start.startsWith('\xff\xd8\xff')) return jpeg
  if (start.startsWith(PNG)) return png
  if (/^RIFF[^]{4}WEBP/.test(start)) return webp
  if (/^[^]{4}(?:ftyp|moov|mdat|wide|free|skip)/.test(start))
    return () => boxes(0, Infinity)
  return null
}

/** Whether a file that starts like this can say where it was made. */
export const mayHaveLocation = (head: Buffer) => scanFor(head) !== null

export function* findLocation(): Scan {
  const scan = scanFor(yield { at: 0, length: 12 })
  if (scan) yield* scan()
}

/** Reads one piece of metadata and has it replaced if `clean` found something. */
function* block(
  at: number,
  length: number,
  clean: (bytes: Buffer) => Buffer | null
): Scan {
  if (length > MAX_BLOCK) return
  const bytes = yield { at, length }
  const cleaned = bytes.length === length ? clean(bytes) : null
  if (cleaned) yield change(at, bytes, cleaned)
}

/** Only what differs, as many changes may have to wait for the whole file. */
function change(at: number, before: Buffer, after: Buffer): Step {
  let start = 0
  let end = after.length
  while (start < end && before[start] === after[start]) start++
  while (end > start && before[end - 1] === after[end - 1]) end--
  return { at: at + start, bytes: Buffer.from(after.subarray(start, end)) }
}

// Pieces of metadata. Each answers a changed copy, or null.

const TYPE_BYTES = [0, 1, 1, 2, 4, 8, 1, 1, 2, 4, 8, 4, 8, 4]
const GPS_TAG = 0x8825
const LAST_GPS_TAG = 0x1f
/** A file can point at one place many times, or say that a value is huge. */
const MAX_GPS = 4
const MAX_GPS_VALUE = 4096
const XMP_TAG = 0x02bc

/** EXIF: takes the GPS directory out, with the values it points at. */
function cleanExif(source: Buffer): Buffer | null {
  const copy = Buffer.from(source)
  const data = copy.subarray(
    copy.toString('latin1', 0, 6) === EXIF ? EXIF.length : 0
  )
  const order = data.toString('latin1', 0, 2)
  if (order !== 'II' && order !== 'MM') return null
  const little = order === 'II'
  const fits = (at: number, length: number) => at + length <= data.length
  const u16 = (at: number) =>
    little ? data.readUInt16LE(at) : data.readUInt16BE(at)
  const u32 = (at: number) =>
    little ? data.readUInt32LE(at) : data.readUInt32BE(at)
  /** The entries of a directory that are really there. */
  const entries = (directory: number) =>
    fits(directory, 2)
      ? Math.min(u16(directory), Math.floor((data.length - directory - 2) / 12))
      : 0
  /** Where an entry's value is. Up to four bytes stand in the entry itself. */
  const value = (entry: number) => {
    const length = (TYPE_BYTES[u16(entry + 2)] ?? 1) * u32(entry + 4)
    const at = length > 4 ? u32(entry + 8) : entry + 8
    return fits(at, length) ? data.subarray(at, at + length) : null
  }

  const clearGps = (gps: number) => {
    const size = Math.min(entries(gps), LAST_GPS_TAG + 1)
    for (let each = 0; each < size; each++) {
      const tag = gps + 2 + each * 12
      // A broken photo points at something else.
      if (u16(tag) > LAST_GPS_TAG) break
      value(tag)?.subarray(0, MAX_GPS_VALUE).fill(0)
      data.fill(0, tag, tag + 12)
    }
  }

  let changed = false
  let packets = 0
  if (!fits(0, 8)) return null
  let directory = u32(4)
  const seen = new Set<number>()
  const cleared = new Set<number>()
  while (!seen.has(directory) && seen.size < 8) {
    seen.add(directory)
    const count = entries(directory)
    if (!count) break
    const gps: number[] = []
    for (let index = 0; index < count; index++) {
      const entry = directory + 2 + index * 12
      if (u16(entry) === GPS_TAG) gps.push(entry)
      if (u16(entry) !== XMP_TAG || packets++) continue
      const packet = value(entry)
      const cleaned = packet && cleanXmp(packet)
      if (cleaned) cleaned.copy(packet)
      changed ||= Boolean(cleaned)
    }
    let next = directory + 2 + count * 12
    if (gps.length) {
      const places = new Set(gps.map((entry) => u32(entry + 8)))
      // The entries after it move up, and the link to the next directory.
      const end = Math.min(next + 4, data.length)
      let to = gps[0]
      gps.forEach((entry, index) => {
        const from = entry + 12
        const until = gps[index + 1] ?? end
        data.copyWithin(to, from, until)
        to += until - from
      })
      data.fill(0, to, end)
      const left = count - gps.length
      if (little) data.writeUInt16LE(left, directory)
      else data.writeUInt16BE(left, directory)
      next = directory + 2 + left * 12
      for (const place of places) {
        if (place < 8 || seen.has(place) || cleared.has(place)) continue
        if (cleared.size === MAX_GPS) break
        cleared.add(place)
        clearGps(place)
      }
      changed = true
    }
    directory = fits(next, 4) ? u32(next) : 0
  }
  return changed ? copy : null
}

const XMP_PREFIX = String.raw`[^\s<>/=:"']+:`
const XMP_NAME = String.raw`(?:GPS\w*|Latitude|Longt?itude)`
/** An element's prefix can be left out, when it says what it belongs to. */
const XMP_ELEMENT = String.raw`((?:${XMP_PREFIX})?${XMP_NAME})`
/**
 * `exif:GPSLatitude="…"`, or the start or end of an element of that name. A
 * start comes with the text behind it.
 */
const XMP_LOCATION = new RegExp(
  String.raw`[ \t\r\n]${XMP_PREFIX}${XMP_NAME}\s*=\s*(?:"[^"<]*"|'[^'<]*')|<${XMP_ELEMENT}(?=[\s/>])[^<]*|</${XMP_ELEMENT}\s*>`,
  'gi'
)

/** How long a tag is that text starts with, and whether it is all there is. */
function tagAt(text: string) {
  let quote = ''
  for (let at = 0; at < text.length; at++) {
    const letter = text[at]
    if (quote) {
      if (letter === quote) quote = ''
    } else if (letter === '"' || letter === "'") quote = letter
    else if (letter === '>')
      return { length: at + 1, empty: text[at - 1] === '/' }
  }
  return { length: text.length, empty: false }
}

/** Where XMP has coordinates, whatever an element wraps them in. */
function* xmpLocations(text: string) {
  /** An element that is still open: what it holds goes with it. */
  let open: { name: string; start: number } | undefined
  let inside: { start: number; end: number }[] = []
  for (const { 0: found, 1: starts, 2: ends, index } of text.matchAll(
    XMP_LOCATION
  )) {
    let end = index + found.length
    if (starts) {
      const tag = tagAt(found)
      end = index + tag.length
      if (!tag.empty) {
        open ??= { name: starts, start: index }
        continue
      }
    } else if (ends) {
      if (ends !== open?.name) continue
      yield { start: open.start, end }
      open = undefined
      inside = []
      continue
    }
    if (open) inside.push({ start: index, end })
    else yield { start: index, end }
  }
  // The packet ended before the element did.
  yield* inside
}

/**
 * XMP: blanks out coordinates, which are XML attributes or elements. It may be
 * in UTF-16 or UTF-32, which for these letters is ASCII between zeros.
 */
function cleanXmp(packet: Buffer): Buffer | null {
  const text = packet.toString('latin1').replaceAll('\0', '')
  let cleaned: Buffer | undefined
  let at = 0
  let letters = 0
  /** Where a letter of the text is in the packet. Only ever looks ahead. */
  const placeOf = (letter: number) => {
    for (; letters <= letter; at++) if (packet[at]) letters++
    return at - 1
  }
  for (const { start, end } of xmpLocations(text)) {
    cleaned ??= Buffer.from(packet)
    const from = placeOf(start)
    const width = placeOf(start + 1) - from
    const to = placeOf(end - 1)
    cleaned.fill(0, from, to + 1)
    for (let space = from; space <= to; space += width) cleaned[space] = 32
  }
  return cleaned ?? null
}

function cleanJpegSegment(segment: Buffer): Buffer | null {
  if (segment.toString('latin1', 0, EXIF.length) === EXIF)
    return cleanExif(segment)
  const start = segment.toString('latin1', 0, MORE_XMP.length)
  return start.startsWith(XMP) || start === MORE_XMP ? cleanXmp(segment) : null
}

const PNG_XMP = 'XML:com.adobe.xmp\0'
/** EXIF or XMP as a text of hexadecimal digits, from ImageMagick and Exiv2. */
const RAW_PROFILE = /^Raw profile type (?:exif|APP1|xmp)\0/i

/** A PNG chunk from its type to its checksum. */
function cleanPngChunk(
  chunk: Buffer,
  unpack: (data: Buffer) => Buffer | null
): Buffer | null {
  const type = chunk.toString('latin1', 0, 4)
  const data = chunk.subarray(4, -4)
  const text = data.toString('latin1')
  let kept = type
  let cleaned: Buffer | null = null
  const blank = () => {
    kept = 'tEXt'
    const comment = Buffer.alloc(data.length, ' ')
    comment.write('Comment\0')
    return comment
  }
  /** Where the text starts if it is packed, or else 0. */
  const packedAt = (name: number) =>
    type === 'zTXt'
      ? name + 1
      : type === 'iTXt' && data[name] === 1
        ? // Its language stands in between, as a code and in words.
          data.indexOf(0, data.indexOf(0, name + 2) + 1) + 1
        : 0
  const profile = RAW_PROFILE.exec(text)
  if (type === 'eXIf') cleaned = cleanExif(data)
  // How ImageMagick keeps EXIF values when it makes a PNG of a photo.
  else if (/^exif:GPS/i.test(text)) cleaned = blank()
  // Packed text would have another length without its location, so then it goes
  // as a whole.
  else if (profile) {
    const packed = packedAt(profile[0].length)
    const words = packed ? unpack(data.subarray(packed)) : data
    const bytes = words && fromHex(words.toString('latin1'))
    if (!bytes || cleanExif(bytes) || cleanXmp(bytes)) cleaned = blank()
  } else if (text.startsWith(PNG_XMP)) {
    const packed = packedAt(PNG_XMP.length)
    const words = packed ? unpack(data.subarray(packed)) : null
    if (!packed) cleaned = cleanXmp(data)
    else if (!words || cleanXmp(words)) cleaned = blank()
  }
  if (!cleaned) return null
  const body = Buffer.concat([Buffer.from(kept), cleaned])
  const checksum = Buffer.alloc(4)
  checksum.writeUInt32BE(crc32(body))
  return Buffer.concat([body, checksum])
}

/** What follows a raw profile's name and length. */
const fromHex = (text: string) =>
  Buffer.from(
    text.replace(/^[^]*?\n *\w+\n *\d+\n/, '').replace(/\s+/g, ''),
    'hex'
  )

/** Unpacks the few texts a real PNG has. The rest is null, and not worth it. */
function unpacker() {
  let left = 2 * MAX_BLOCK
  return (data: Buffer) => {
    if (left <= 0) return null
    try {
      const text = inflateSync(data, { maxOutputLength: MAX_BLOCK })
      left -= text.length
      return text
    } catch {
      left -= MAX_BLOCK
      return Buffer.alloc(0)
    }
  }
}

// Photos.

function* jpeg(): Scan {
  let at = 2
  for (let count = 0; count < MAX_SEGMENTS; count++) {
    const head = yield { at, length: 4 }
    if (head.length < 4 || head[0] !== 0xff) return
    const marker = head[1]
    // The picture itself, or its end.
    if (marker === 0xda || marker === 0xd9) break
    if (marker === 0xff) {
      at++
      continue
    }
    const length = head.readUInt16BE(2)
    if (length < 2) return
    if (marker === 0xe1) yield* block(at + 4, length - 2, cleanJpegSegment)
    at += 2 + length
  }
  yield* afterPicture(at)
}

const WINDOW = 64 * 1024
/** The start of a JPEG's metadata, or of a video. */
const EMBEDDED =
  /\xff\xe1[^]{2}(?:Exif\0\0|http:\/\/ns\.adobe\.com\/xap\/1\.0\/\0)|\0\0[^]{2}ftyp/g

/**
 * Phones put more behind the picture: a second one, or the few seconds of
 * video of a motion photo. Each has a location of its own.
 */
function* afterPicture(at: number): Scan {
  for (;;) {
    const window = yield { at, length: WINDOW + 64 }
    let passed = 0
    for (const { 0: start, index } of window
      .toString('latin1')
      .matchAll(EMBEDDED)) {
      if (index < passed) continue
      if (start.endsWith('ftyp')) return yield* boxes(at + index, Infinity)
      const length = window.readUInt16BE(index + 2)
      if (length < 2) continue
      yield* block(at + index + 4, length - 2, cleanJpegSegment)
      passed = index + 2 + length
    }
    if (window.length < WINDOW + 64) return
    at += Math.max(WINDOW, passed)
  }
}

function* png(): Scan {
  let at = PNG.length
  const unpack = unpacker()
  for (;;) {
    const head = yield { at, length: 8 }
    if (head.length < 8) return
    const length = head.readUInt32BE(0)
    if (/^(?:eXIf|tEXt|iTXt|zTXt)$/.test(head.toString('latin1', 4)))
      yield* block(at + 4, length + 8, (chunk) => cleanPngChunk(chunk, unpack))
    at += length + 12
  }
}

function* webp(): Scan {
  let at = 12
  for (;;) {
    const head = yield { at, length: 8 }
    if (head.length < 8) return
    const type = head.toString('latin1', 0, 4)
    const length = head.readUInt32LE(4)
    if (type === 'EXIF') yield* block(at + 8, length, cleanExif)
    if (type === 'XMP ') yield* block(at + 8, length, cleanXmp)
    at += 8 + length + (length % 2)
  }
}

// MP4, MOV, HEIC and AVIF: boxes of a size, a type and what is in them.

type Item = {
  at: number
  length: number
  clean: (bytes: Buffer) => Buffer | null
}

/** The kind of box that Adobe keeps XMP in. */
const XMP_BOX = 'be7acfcb97a942e89c71999491e3afac'
const cleanUserBox = (box: Buffer) =>
  box.toString('hex', 0, 16) === XMP_BOX ? cleanXmp(box) : null

function* boxes(at: number, end: number, depth = 0): Scan {
  /** A photo's metadata, which its index says is further on. */
  let items: Item[] | undefined
  for (let count = 0; at + 8 <= end && count < MAX_BOXES; count++) {
    const head = yield { at, length: 16 }
    if (head.length < 8) return
    const type = head.toString('latin1', 4, 8)
    let header = 8
    let size = head.readUInt32BE(0)
    if (size === 1) {
      if (head.length < 16) return
      header = 16
      size = Number(head.readBigUInt64BE(8))
    } else if (size === 0) size = end - at
    const next = at + size
    if (size < header || next > end) return
    const body = at + header
    if (/^(?:moov|trak|mpvd)$/.test(type) && depth < MAX_DEPTH)
      yield* boxes(body, next, depth + 1)
    else if (type === 'udta') yield* block(body, size - header, cleanTags)
    else if (type === 'uuid') yield* block(body, size - header, cleanUserBox)
    else if (type === 'meta' && size - header <= MAX_BLOCK) {
      const meta = yield { at: body, length: size - header }
      const cleaned = cleanTags(meta, true)
      if (cleaned) yield change(body, meta, cleaned)
      if (!depth) items ??= photoItems(meta)
    }
    while (items?.length && items[0].at < next) {
      const item = items.shift()!
      yield* block(item.at, item.length, item.clean)
    }
    // A stream's video follows in thousands of pieces, without a location.
    if (type === 'moof' && !items?.length) return
    at = next
  }
}

type Box = { type: string; start: number; body: number; end: number }

function children(data: Buffer, at: number, end: number): Box[] {
  const found: Box[] = []
  while (at + 8 <= end) {
    const size = data.readUInt32BE(at)
    if (size < 8 || at + size > end) break
    const type = data.toString('latin1', at + 4, at + 8)
    found.push({ type, start: at, body: at + 8, end: at + size })
    at += size
  }
  return found
}

/** What a video says about itself, in the ways of Android and of Apple. */
function cleanTags(source: Buffer, meta = false): Buffer | null {
  const data = Buffer.from(source)
  let changed = false
  const drop = ({ start, body, end }: Box) => {
    data.write('free', start + 4, 'latin1')
    data.fill(0, body, end)
    changed = true
  }
  const walk = (at: number, end: number, inMeta: boolean) => {
    // Apple's `meta` has no version in front of its boxes.
    if (inMeta && data.toString('latin1', at + 4, at + 8) !== 'hdlr') at += 4
    const named = new Set<number>()
    for (const box of children(data, at, end)) {
      if (box.type === '\xa9xyz' || box.type === 'loci') drop(box)
      else if (box.type === 'XMP_') {
        const cleaned = cleanXmp(data.subarray(box.body, box.end))
        cleaned?.copy(data, box.body)
        changed ||= Boolean(cleaned)
      } else if (box.type === 'meta' && !inMeta) walk(box.body, box.end, true)
      else if (box.type === 'keys')
        children(data, box.body + 8, box.end).forEach((key, index) => {
          if (/\.location\./.test(data.toString('latin1', key.body, key.end)))
            named.add(index + 1)
        })
      else if (box.type === 'ilst')
        for (const entry of children(data, box.body, box.end))
          if (
            entry.type === '\xa9xyz' ||
            named.has(data.readUInt32BE(entry.start + 4))
          )
            drop(entry)
    }
  }
  walk(0, data.length, meta)
  return changed ? data : null
}

/** In HEIC the TIFF header's distance stands before the EXIF data. */
function cleanHeicExif(source: Buffer): Buffer | null {
  if (source.length < 4) return null
  const start = 4 + source.readUInt32BE(0)
  const cleaned = cleanExif(source.subarray(start))
  return cleaned && Buffer.concat([source.subarray(0, start), cleaned])
}

/** Where a HEIC or AVIF photo keeps its EXIF and XMP. */
function photoItems(meta: Buffer): Item[] {
  try {
    const parts = children(meta, 4, meta.length)
    const names = parts.find(({ type }) => type === 'iinf')
    const places = parts.find(({ type }) => type === 'iloc')
    if (!names || !places) return []
    let end = 0
    return itemPlaces(meta, places, itemKinds(meta, names))
      .sort((a, b) => a.at - b.at)
      .filter((item) => {
        // Each has a place of its own, except in files made to waste time.
        if (item.at < end) return false
        end = item.at + item.length
        return true
      })
  } catch (error) {
    // A table that ends too early.
    if (error instanceof RangeError) return []
    throw error
  }
}

function itemKinds(meta: Buffer, { body, end }: Box) {
  const kinds = new Map<number, Item['clean']>()
  const first = body + (meta[body] === 0 ? 6 : 8)
  for (const entry of children(meta, first, end)) {
    const wide = meta[entry.body] > 2
    const id = wide
      ? meta.readUInt32BE(entry.body + 4)
      : meta.readUInt16BE(entry.body + 4)
    const kind = meta.toString(
      'latin1',
      entry.body + (wide ? 10 : 8),
      entry.end
    )
    if (kind.startsWith('Exif')) kinds.set(id, cleanHeicExif)
    else if (/^mime.*\0application\/rdf\+xml/s.test(kind))
      kinds.set(id, cleanXmp)
  }
  return kinds
}

function itemPlaces(meta: Buffer, box: Box, kinds: Map<number, Item['clean']>) {
  let at = box.body
  const take = (bytes: number) => {
    at += bytes
    if (bytes === 8) return Number(meta.readBigUInt64BE(at - 8))
    return bytes ? meta.readUIntBE(at - bytes, bytes) : 0
  }
  const version = take(1)
  at += 3
  const sizes = take(2)
  const [offset, length, base, index] = [12, 8, 4, 0].map(
    (shift) => (sizes >> shift) & 15
  )
  const items: Item[] = []
  for (let left = take(version < 2 ? 2 : 4); left > 0; left--) {
    const clean = kinds.get(take(version < 2 ? 2 : 4))
    // 0: counted from the start of the file, as cameras do.
    const method = version ? take(2) & 15 : 0
    const elsewhere = take(2)
    const from = take(base)
    const pieces = take(2)
    for (let piece = 0; piece < pieces; piece++) {
      if (version) take(index)
      const item = { at: from + take(offset), length: take(length) }
      if (clean && !method && !elsewhere && pieces === 1)
        items.push({ ...item, clean })
    }
  }
  return items
}
