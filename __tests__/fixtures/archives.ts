import { crc32, deflateRawSync } from 'node:zlib'
import * as tar from 'tar-stream'

/**
 * Hand-written ZIP for the paths, flags and sizes real writers refuse to
 * produce. A name given as text is marked UTF-8; one given as bytes is not.
 */
export function rawZip(
  items: {
    name: string | Buffer
    data?: Buffer
    flags?: number
    method?: number
    mode?: number
    crc?: number
    declaredSize?: number
  }[]
) {
  const contents: Buffer[] = []
  const directory: Buffer[] = []
  let offset = 0
  for (const item of items) {
    const name =
      typeof item.name === 'string' ? Buffer.from(item.name) : item.name
    const data = item.data ?? Buffer.alloc(0)
    const stored = item.method === 8 ? deflateRawSync(data) : data
    const flags = typeof item.name === 'string' ? 0x800 : 0
    const mode = name.at(-1) === 0x2f ? 0o040755 : 0o100644
    const local = Buffer.alloc(30)
    local.writeUInt32LE(0x04034b50)
    local.writeUInt16LE(20, 4)
    local.writeUInt16LE(item.flags ?? flags, 6)
    local.writeUInt16LE(item.method ?? 0, 8)
    local.writeUInt32LE(item.crc ?? crc32(data), 14)
    local.writeUInt32LE(stored.length, 18)
    local.writeUInt32LE(item.declaredSize ?? data.length, 22)
    local.writeUInt16LE(name.length, 26)
    const central = Buffer.alloc(46)
    central.writeUInt32LE(0x02014b50)
    central.writeUInt16LE(0x314, 4)
    local.copy(central, 6, 4, 28)
    central.writeUInt32LE(((item.mode ?? mode) * 65536) >>> 0, 38)
    central.writeUInt32LE(offset, 42)
    contents.push(local, name, stored)
    directory.push(central, name)
    offset += local.length + name.length + stored.length
  }
  const central = Buffer.concat(directory)
  const end = Buffer.alloc(22)
  end.writeUInt32LE(0x06054b50)
  end.writeUInt16LE(items.length, 8)
  end.writeUInt16LE(items.length, 10)
  end.writeUInt32LE(central.length, 12)
  end.writeUInt32LE(offset, 16)
  return Buffer.concat([...contents, central, end])
}

export async function collect(stream: AsyncIterable<unknown>) {
  const chunks: Uint8Array[] = []
  for await (const chunk of stream) chunks.push(chunk as Uint8Array)
  return Buffer.concat(chunks)
}

export async function tarBytes(
  entries: {
    name: string
    type?: tar.Header['type']
    data?: Buffer | string
    linkname?: string
  }[]
) {
  const pack = tar.pack()
  const packed = collect(pack)
  for (const { data = '', type = 'file', ...header } of entries)
    pack.entry({ ...header, type }, data)
  pack.finalize()
  return packed
}
