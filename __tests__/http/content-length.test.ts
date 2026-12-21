import { createApp } from '@/server/app'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { chmod, mkdtemp, rm, stat, unlink, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { gunzipSync } from 'node:zlib'
import {
  afterAll,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { configureAuditWriter } from '@/lib/audit'
import { SIZED_BODY_BYTES } from '@/lib/files/sized-body'
import { MAX_COMPRESSED_BYTES } from '@/lib/http/compression'

// What Bun.serve puts on the wire is the contract here: these tests run on
// Bun (CI's "Bun Runtime Tests" step) and are skipped under Node.
const onBun = typeof Bun !== 'undefined'

const mocks = vi.hoisted(() => ({
  file: null as null | Record<string, unknown>,
  storage: null as unknown,
  onCount: null as null | (() => Promise<void>),
}))

// Under Bun, Vitest's import of zod loses the `z` and default exports that
// zod aliases from its own namespace; plain Bun keeps them. Every other zod
// export is the same namespace, so put them back.
vi.mock('zod', async (importOriginal) => {
  const actual = await importOriginal<typeof import('zod')>()
  return { ...actual, z: actual, default: actual }
})
vi.mock('@/lib/database/prisma', () => {
  const find = async () => mocks.file
  return {
    prisma: {
      file: {
        findUnique: find,
        findFirst: find,
        update: async () => {
          await mocks.onCount?.()
          return {}
        },
      },
      user: { findUnique: async () => null, findFirst: async () => null },
    },
  }
})
vi.mock('@/lib/auth', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth')>()),
  authOptions: {},
  getAuthOptions: async () => ({}),
  getAccessSession: async () => null,
}))
vi.mock('@/lib/auth/server', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/auth/server')>()),
  getServerSession: async () => null,
  getRequestSession: async () => null,
}))
vi.mock('@/lib/config', async (importOriginal) => {
  const actual = await importOriginal<typeof import('@/lib/config')>()
  return {
    ...actual,
    getConfig: async () => actual.DEFAULT_CONFIG,
    getConfigOrDefaults: async () => actual.DEFAULT_CONFIG,
  }
})
vi.mock('@/lib/customization/recovery', () => ({
  isAppearanceRecovery: async () => false,
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => mocks.storage,
}))

let root = ''
let port = 0
let stopServer: (() => void) | null = null
const small = Buffer.from('0123456789abcdef')
// Past 1 MiB Bun sends a local file with sendfile.
const large = Buffer.alloc(1_500_000, 7).map((_, i) => i % 251)

function storage(kind: 'local' | 's3') {
  const at = (path: string) => join(root, path)
  return {
    kind,
    ...(kind === 'local' && { localPath: at }),
    getFileSize: async (path: string) => (await stat(at(path))).size,
    getFileStream: async (
      path: string,
      range?: { start?: number; end?: number },
      signal?: AbortSignal
    ) => createReadStream(at(path), { ...range, signal }),
    getDownloadUrl: async () => null,
    getPublicUrl: async () => null,
  }
}

function fileRow(name: string, mimeType = 'application/octet-stream') {
  return {
    id: `file-${name}`,
    name,
    urlPath: `/owner/${name}`,
    path: name,
    mimeType,
    userId: 'owner',
    visibility: 'PUBLIC',
    password: null,
    size: 1,
  }
}

type Wire = {
  status: number
  headers: Map<string, string[]>
  header: (name: string) => string | undefined
  body: Buffer
}

function dechunk(body: Buffer): Buffer {
  const parts: Buffer[] = []
  let at = 0
  for (;;) {
    const end = body.indexOf('\r\n', at)
    const size = parseInt(body.subarray(at, end).toString('latin1'), 16)
    if (!size) return Buffer.concat(parts)
    parts.push(body.subarray(end + 2, end + 2 + size))
    at = end + 2 + size + 2
  }
}

/** One HTTP/1.1 exchange, read off the socket as the client gets it. */
async function wire(
  path: string,
  { method = 'GET', headers = {} as Record<string, string> } = {}
): Promise<Wire> {
  const socket = connect(port, '127.0.0.1')
  await once(socket, 'connect')
  socket.write(
    [
      `${method} ${path} HTTP/1.1`,
      `Host: 127.0.0.1:${port}`,
      'Connection: close',
      ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`),
      '',
      '',
    ].join('\r\n')
  )
  const chunks: Buffer[] = []
  for await (const chunk of socket) chunks.push(chunk as Buffer)
  const raw = Buffer.concat(chunks)
  const split = raw.indexOf('\r\n\r\n')
  const [statusLine, ...lines] = raw
    .subarray(0, split)
    .toString('latin1')
    .split('\r\n')
  const map = new Map<string, string[]>()
  for (const line of lines) {
    const colon = line.indexOf(':')
    const name = line.slice(0, colon).toLowerCase()
    map.set(name, [...(map.get(name) ?? []), line.slice(colon + 1).trim()])
  }
  let body: Buffer = raw.subarray(split + 4)
  if (map.get('transfer-encoding')?.[0] === 'chunked') body = dechunk(body)
  return {
    status: Number(statusLine.split(' ')[1]),
    headers: map,
    header: (name) => map.get(name)?.join(', '),
    body,
  }
}

const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

beforeAll(async () => {
  if (!onBun) return
  root = await mkdtemp(join(tmpdir(), 'flare-content-length-'))
  await writeFile(join(root, 'small.bin'), small)
  await writeFile(join(root, 'large.bin'), large)
  await writeFile(join(root, 'empty.bin'), '')
  const server = Bun.serve({ port: 0, fetch: createApp().fetch })
  port = server.port ?? 0
  stopServer = () => void server.stop(true)
})

afterAll(async () => {
  stopServer?.()
  if (root) await rm(root, { recursive: true, force: true })
})

beforeEach(() => {
  configureAuditWriter(async () => {})
  mocks.storage = storage('local')
  mocks.file = fileRow('small.bin')
  mocks.onCount = null
})

describe.skipIf(!onBun)('file bytes on the wire', () => {
  for (const kind of ['local', 's3'] as const)
    describe(`${kind} storage`, () => {
      beforeEach(() => {
        mocks.storage = storage(kind)
      })

      it('sends whole files and ranges with Content-Length', async () => {
        for (const path of [
          '/owner/small.bin/raw',
          '/api/files/owner/small.bin',
          '/api/files/owner/small.bin?download=true',
        ]) {
          const whole = await wire(path)
          expect(whole.status).toBe(200)
          expect(whole.header('content-length')).toBe(String(small.length))
          expect(whole.header('transfer-encoding')).toBeUndefined()
          expect(sha(whole.body)).toBe(sha(small))

          const part = await wire(path, { headers: { Range: 'bytes=2-5' } })
          expect(part.status).toBe(206)
          expect(part.header('content-range')).toBe(`bytes 2-5/${small.length}`)
          expect(part.header('content-length')).toBe('4')
          expect(part.body.toString()).toBe('2345')
        }
      })

      it('sends a short range of a large file with its length', async () => {
        mocks.file = fileRow('large.bin', 'video/mp4')
        const part = await wire('/owner/large.bin/raw', {
          headers: { Range: 'bytes=0-1' },
        })
        expect(part.status).toBe(206)
        expect(part.header('content-length')).toBe('2')
        expect(part.header('content-range')).toBe(`bytes 0-1/${large.length}`)
        expect([...part.body]).toEqual([...large.subarray(0, 2)])
      })

      it('answers ranges it cannot satisfy and an empty file', async () => {
        const unsatisfiable = await wire('/owner/small.bin/raw', {
          headers: { Range: `bytes=${small.length}-` },
        })
        expect(unsatisfiable.status).toBe(416)
        expect(unsatisfiable.header('content-range')).toBe(
          `bytes */${small.length}`
        )

        mocks.file = fileRow('empty.bin')
        const empty = await wire('/owner/empty.bin/raw')
        expect(empty.status).toBe(200)
        expect(empty.header('content-length')).toBe('0')
      })
    })

  it('sends a large local file with its length and every byte', async () => {
    mocks.file = fileRow('large.bin', 'video/mp4')
    const whole = await wire('/owner/large.bin/raw')
    expect(whole.status).toBe(200)
    expect(whole.header('content-length')).toBe(String(large.length))
    expect(whole.header('transfer-encoding')).toBeUndefined()
    expect(sha(whole.body)).toBe(sha(large))

    const tail = await wire('/owner/large.bin/raw', {
      headers: { Range: 'bytes=1000000-' },
    })
    expect(tail.status).toBe(206)
    expect(tail.header('content-length')).toBe(String(large.length - 1e6))
    expect(sha(tail.body)).toBe(sha(large.subarray(1e6)))
  })

  it('streams a large object from storage without a local path', async () => {
    // Bun.serve sends a stream without its length; reading a large object
    // into memory first would hold it there.
    expect(large.length).toBeGreaterThan(SIZED_BODY_BYTES)
    mocks.storage = storage('s3')
    mocks.file = fileRow('large.bin', 'video/mp4')
    const whole = await wire('/owner/large.bin/raw')
    expect(whole.status).toBe(200)
    expect(whole.header('content-length')).toBeUndefined()
    expect(whole.header('transfer-encoding')).toBe('chunked')
    expect(sha(whole.body)).toBe(sha(large))
  })

  it('decides ranges once, so Bun never applies one Flare ignored', async () => {
    const spaced = await wire('/owner/small.bin/raw', {
      headers: { Range: 'bytes = 2 - 5' },
    })
    expect(spaced.status).toBe(206)
    expect(spaced.headers.get('content-range')).toEqual([
      `bytes 2-5/${small.length}`,
    ])
    expect(spaced.headers.get('accept-ranges')).toEqual(['bytes'])

    const several = await wire('/owner/small.bin/raw', {
      headers: { Range: 'bytes=0-1,4-5' },
    })
    expect(several.status).toBe(200)
    expect(several.header('content-length')).toBe(String(small.length))
    expect(several.headers.get('accept-ranges')).toEqual(['bytes'])
  })

  it('answers HEAD with the length GET sends', async () => {
    const head = await wire('/owner/small.bin/raw', { method: 'HEAD' })
    expect(head.status).toBe(200)
    expect(head.header('content-length')).toBe(String(small.length))
    expect(head.body.length).toBe(0)

    const page = await wire('/api/no-such-route')
    const pageHead = await wire('/api/no-such-route', { method: 'HEAD' })
    expect(page.status).toBe(404)
    expect(pageHead.status).toBe(404)
    expect(pageHead.header('content-length')).toBe(String(page.body.length))
    expect(Number(pageHead.header('content-length'))).toBeGreaterThan(0)
  })

  it('answers 404 for a file deleted while its view was counted', async () => {
    await writeFile(join(root, 'going.bin'), small)
    mocks.file = fileRow('going.bin')
    mocks.onCount = () => unlink(join(root, 'going.bin'))
    const response = await wire('/owner/going.bin/raw')
    expect(response.status).toBe(404)
  })

  // Root opens a file whatever its mode.
  it.skipIf(process.getuid?.() === 0)(
    'counts nothing for a local file it cannot open',
    async () => {
      const locked = join(root, 'locked.bin')
      await writeFile(locked, small)
      await chmod(locked, 0o000)
      mocks.file = fileRow('locked.bin')
      let counted = 0
      mocks.onCount = async () => {
        counted++
      }
      try {
        const response = await wire('/owner/locked.bin/raw')
        expect(counted).toBe(0)
        expect(response.status).toBe(500)
        // Flare's own answer, not one from Bun's error handler.
        expect(response.header('content-type')).toMatch(/^application\/json/)
      } finally {
        await chmod(locked, 0o600)
      }
    }
  )

  it('never lets Bun name the stored object in Content-Disposition', async () => {
    mocks.file = fileRow('small.bin', 'image/png')
    const thumbnail = await wire('/api/files/file-small.bin/thumbnail')
    expect(thumbnail.status).toBe(200)
    expect(thumbnail.header('content-disposition')).toBeUndefined()
  })

  it('keeps text/plain on text error bodies', async () => {
    const response = await wire('/api/files/file-small.bin/thumbnail?w=abc')
    expect(response.status).toBe(400)
    expect(response.header('content-type')).toBe('text/plain; charset=utf-8')
    expect(response.body.toString()).toBe('w must be a positive whole number')
  })
})

describe.skipIf(!onBun)('pages and JSON on the wire', () => {
  const gzip = { 'Accept-Encoding': 'gzip, deflate, br, zstd' }

  it('sends a page gzipped, with the length of what it sends', async () => {
    const plain = await wire('/api/no-such-route')
    expect(plain.header('content-encoding')).toBeUndefined()
    expect(plain.header('vary')).toBe('Accept-Encoding')

    const page = await wire('/api/no-such-route', { headers: gzip })
    expect(page.status).toBe(404)
    expect(page.header('content-encoding')).toBe('gzip')
    expect(page.header('vary')).toBe('Accept-Encoding')
    expect(page.header('transfer-encoding')).toBeUndefined()
    expect(page.header('content-length')).toBe(String(page.body.length))
    expect(page.body.length).toBeLessThan(plain.body.length / 2)
    expect(sha(gunzipSync(page.body))).toBe(sha(plain.body))

    const head = await wire('/api/no-such-route', {
      method: 'HEAD',
      headers: gzip,
    })
    expect(head.header('content-encoding')).toBeUndefined()
    expect(head.header('content-length')).toBe(String(plain.body.length))
    expect(head.body.length).toBe(0)
  })

  it('sends a JSON answer gzipped', async () => {
    mocks.file = {
      ...fileRow('scan.png', 'image/png'),
      isOcrProcessed: true,
      ocrText: 'Text Flare read from this image. '.repeat(100),
      ocrConfidence: 0.9,
      ocrTagsPendingAt: null,
    }
    const plain = await wire('/api/files/file-scan.png/ocr')
    expect(plain.status).toBe(200)
    const json = await wire('/api/files/file-scan.png/ocr', { headers: gzip })
    expect(json.header('content-encoding')).toBe('gzip')
    expect(json.header('content-length')).toBe(String(json.body.length))
    expect(sha(gunzipSync(json.body))).toBe(sha(plain.body))

    mocks.file = {
      ...mocks.file,
      ocrText: 'Text Flare read from this image. '.repeat(40_000),
    }
    const long = await wire('/api/files/file-scan.png/ocr', { headers: gzip })
    expect(long.status).toBe(200)
    expect(long.body.length).toBeGreaterThan(MAX_COMPRESSED_BYTES)
    expect(long.header('content-encoding')).toBeUndefined()
    expect(long.header('vary')).toBe('Accept-Encoding')
    expect(long.header('content-length')).toBe(String(long.body.length))
  })

  it('sends file bytes as stored, whatever their type', async () => {
    const markup = Buffer.from('<p>stored page</p>\n'.repeat(200))
    await writeFile(join(root, 'page.html'), markup)
    await writeFile(join(root, 'data.json'), markup)
    for (const [name, type] of [
      ['page.html', 'text/html'],
      ['data.json', 'application/json'],
    ]) {
      mocks.file = fileRow(name, type)
      for (const path of [
        `/owner/${name}/raw`,
        `/api/files/owner/${name}`,
        `/api/files/owner/${name}?download=true`,
        `/api/files/file-${name}/download`,
      ]) {
        const whole = await wire(path, { headers: gzip })
        expect(whole.status, path).toBe(200)
        expect(whole.header('content-encoding'), path).toBeUndefined()
        expect(whole.header('vary') ?? '', path).not.toMatch(/accept-encoding/i)
        expect(whole.header('content-length'), path).toBe(String(markup.length))
        expect(sha(whole.body), path).toBe(sha(markup))

        const part = await wire(path, {
          headers: { ...gzip, Range: 'bytes=0-1499' },
        })
        expect(part.status, path).toBe(206)
        expect(part.header('content-encoding'), path).toBeUndefined()
        expect(part.header('content-length'), path).toBe('1500')
        expect(sha(part.body), path).toBe(sha(markup.subarray(0, 1500)))
      }
    }
  })
})
