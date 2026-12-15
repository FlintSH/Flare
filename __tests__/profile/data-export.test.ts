import { GET } from '@/app/api/profile/export/route'
import { randomBytes } from 'node:crypto'
import { once } from 'node:events'
import { existsSync } from 'node:fs'
import { chmod, mkdir, mkdtemp, readdir, rm, writeFile } from 'node:fs/promises'
import { createServer } from 'node:http'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { Readable } from 'node:stream'
import { setTimeout as delay } from 'node:timers/promises'
import {
  afterAll,
  afterEach,
  beforeAll,
  beforeEach,
  describe,
  expect,
  it,
  vi,
} from 'vitest'
import yauzl from 'yauzl'

import { configureAuditWriter } from '@/lib/audit'
import { S3StorageProvider } from '@/lib/storage/providers/s3'

type ExportFile = {
  name: string
  path: string
  uploadedAt: Date
  mimeType: string
  size: number
  visibility: 'PUBLIC' | 'PRIVATE'
  isOcrProcessed: boolean
  ocrText: string | null
  isPaste: boolean
  storageTarget?: unknown
}

const state = vi.hoisted(() => ({
  files: [] as ExportFile[],
  provider: undefined as unknown,
  localStreams: [] as import('node:fs').ReadStream[],
  hangStat: null as Promise<never> | null,
}))

// Record local read streams, so a test can check they are closed.
vi.mock('node:fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs')>()
  return {
    ...actual,
    createReadStream: ((
      ...args: Parameters<typeof actual.createReadStream>
    ) => {
      const stream = actual.createReadStream(...args)
      state.localStreams.push(stream)
      return stream
    }) as typeof actual.createReadStream,
  }
})

// A volume that stops answering, for one test.
vi.mock('node:fs/promises', async (importOriginal) => {
  const actual = await importOriginal<typeof import('node:fs/promises')>()
  return {
    ...actual,
    stat: ((...args: Parameters<typeof actual.stat>) =>
      state.hangStat ?? actual.stat(...args)) as typeof actual.stat,
  }
})

vi.mock('@/lib/http/access', () => ({
  requireAccount: async () => ({ id: 'export-owner' }),
}))
vi.mock('@/lib/database/prisma', () => ({
  prisma: {
    user: {
      findUnique: async () => ({
        id: 'export-owner',
        name: 'Export Owner',
        email: 'owner@example.test',
        createdAt: new Date('2026-01-01T00:00:00Z'),
        updatedAt: new Date('2026-01-01T00:00:00Z'),
      }),
    },
    // Pages through the files as the export asks for them, in their order.
    file: {
      findMany: async ({
        take,
        where,
      }: {
        take: number
        where: { OR?: [unknown, { id: { gt: string } }] }
      }) => {
        const rows = state.files.map((file, index) => ({
          ...file,
          id: `file-${String(index).padStart(6, '0')}`,
          folderId: null,
          tags: [],
        }))
        // The rows are already in upload order, so the page starts after the
        // last one by id.
        const after = where.OR?.[1].id.gt
        const start = after ? rows.findIndex((row) => row.id > after) : 0
        if (start === -1) return []
        return rows.slice(start, start + take)
      },
      // Every file the export is asked about still has its record.
      count: async () => 1,
    },
    vaultFolder: { findMany: async () => [] },
    shortenedUrl: { findMany: async () => [] },
  },
}))
vi.mock('@/lib/storage', () => ({
  getStorageProvider: async () => state.provider,
}))

function exportFile(
  name: string,
  path: string,
  uploadedAt = '2026-10-01T12:00:00Z'
): ExportFile {
  return {
    name,
    path,
    uploadedAt: new Date(uploadedAt),
    mimeType: 'application/octet-stream',
    size: 0.01,
    visibility: 'PRIVATE',
    isOcrProcessed: false,
    ocrText: null,
    isPaste: false,
  }
}

/** An S3-kind provider whose objects are in-memory buffers. */
function s3Provider(
  objects: Record<string, Buffer>,
  open?: (path: string) => Readable | undefined
) {
  const opened: string[] = []
  return {
    opened,
    provider: {
      kind: 's3',
      target: {
        provider: 's3',
        bucket: 'export-bucket',
        region: 'test',
        endpoint: '',
        forcePathStyle: false,
      },
      getFileStream: async (path: string) => {
        opened.push(path)
        const custom = open?.(path)
        if (custom) return custom
        const bytes = objects[path]
        if (!bytes)
          throw Object.assign(new Error(`NoSuchKey: ${path}`), {
            name: 'NoSuchKey',
          })
        // Several chunks, so the archive reads the source over multiple turns.
        const chunks: Buffer[] = []
        for (let offset = 0; offset < bytes.length; offset += 16 * 1024)
          chunks.push(bytes.subarray(offset, offset + 16 * 1024))
        return Readable.from(chunks.length ? chunks : [Buffer.alloc(0)])
      },
    },
  }
}

async function unzip(archive: Buffer) {
  const zip = await new Promise<yauzl.ZipFile>((resolve, reject) =>
    yauzl.fromBuffer(archive, { lazyEntries: true }, (error, file) =>
      error ? reject(error) : resolve(file)
    )
  )
  const entries = new Map<string, Buffer>()
  await new Promise<void>((resolve, reject) => {
    zip.on('entry', (entry: yauzl.Entry) => {
      zip.openReadStream(entry, async (error, stream) => {
        if (error) return reject(error)
        const chunks: Buffer[] = []
        try {
          for await (const chunk of stream) chunks.push(chunk as Buffer)
        } catch (readError) {
          return reject(readError)
        }
        if (entries.has(entry.fileName))
          return reject(new Error(`Duplicate entry ${entry.fileName}`))
        entries.set(entry.fileName, Buffer.concat(chunks))
        zip.readEntry()
      })
    })
    zip.on('end', resolve)
    zip.on('error', reject)
    zip.readEntry()
  })
  return entries
}

function exportRequest() {
  return GET(new Request('https://flare.test/api/profile/export'))
}

const originalCwd = process.cwd()
let root: string

beforeEach(async () => {
  // The route resolves temporary paths from the working directory, as a
  // deployment does from /app. `public/` exists there in a real install.
  root = await mkdtemp(join(tmpdir(), 'flare-export-'))
  await mkdir(join(root, 'public'))
  process.chdir(root)
  configureAuditWriter(async () => {})
  state.files = []
  state.localStreams = []
})

afterEach(async () => {
  process.chdir(originalCwd)
  await rm(root, { recursive: true, force: true })
})

describe('profile data export from S3 storage', () => {
  it('keeps a traversal filename inside the archive and writes nothing outside it', async () => {
    const payload = Buffer.from('<script>document.title="audit"</script>')
    const { provider } = s3Provider({ 'uploads/o/1/audit-proof.html': payload })
    state.provider = provider
    state.files = [
      exportFile(
        '../../../public/audit-proof.html',
        'uploads/o/1/audit-proof.html'
      ),
    ]

    const response = await exportRequest()
    expect(response.status).toBe(200)
    const entries = await unzip(Buffer.from(await response.arrayBuffer()))

    expect(existsSync(join(root, 'public', 'audit-proof.html'))).toBe(false)
    expect(await readdir(join(root, 'public'))).toEqual([])
    expect(entries.get('files/2026-10-01/audit-proof.html')).toEqual(payload)
  })

  it('exports the bytes of every stored object', async () => {
    const objects = {
      'uploads/o/1/first.bin': Buffer.alloc(70_000, 1),
      'uploads/o/2/second.bin': Buffer.from('second object'),
      'uploads/o/3/third.bin': Buffer.alloc(40_000, 3),
    }
    const { provider } = s3Provider(objects)
    state.provider = provider
    state.files = [
      exportFile('first.bin', 'uploads/o/1/first.bin'),
      exportFile('second.bin', 'uploads/o/2/second.bin'),
      exportFile('third.bin', 'uploads/o/3/third.bin'),
    ]

    const response = await exportRequest()
    const entries = await unzip(Buffer.from(await response.arrayBuffer()))

    expect(entries.get('files/2026-10-01/first.bin')).toEqual(
      objects['uploads/o/1/first.bin']
    )
    expect(entries.get('files/2026-10-01/second.bin')).toEqual(
      objects['uploads/o/2/second.bin']
    )
    expect(entries.get('files/2026-10-01/third.bin')).toEqual(
      objects['uploads/o/3/third.bin']
    )
    const userData = JSON.parse(entries.get('user-data.json')!.toString())
    expect(userData).toMatchObject({
      id: 'export-owner',
      files: [
        { name: 'first.bin' },
        { name: 'second.bin' },
        { name: 'third.bin' },
      ],
    })
    // The layout the account guide documents.
    expect(Object.keys(userData)).toEqual([
      'id',
      'name',
      'email',
      'createdAt',
      'updatedAt',
      'files',
      'shortenedUrls',
    ])
    // Each file names its entry, so its metadata can be matched to its bytes.
    expect(userData.files[0]).toEqual({
      name: 'first.bin',
      mimeType: 'application/octet-stream',
      size: 0.01,
      visibility: 'PRIVATE',
      uploadedAt: '2026-10-01T12:00:00.000Z',
      isOcrProcessed: false,
      ocrText: null,
      isPaste: false,
      path: 'uploads/o/1/first.bin',
      entry: 'files/2026-10-01/first.bin',
      folder: null,
      tags: [],
    })
    expect(entries.has('skipped-files.txt')).toBe(false)
  })

  it('gives files that share a name and day separate archive entries', async () => {
    const objects = {
      'uploads/o/1/report.pdf': Buffer.from('first report'),
      'uploads/o/2/report.pdf': Buffer.from('second report'),
      'uploads/o/3/Report.PDF': Buffer.from('third report'),
      'uploads/o/4/report.pdf': Buffer.from('next day'),
    }
    const { provider } = s3Provider(objects)
    state.provider = provider
    state.files = [
      exportFile('report.pdf', 'uploads/o/1/report.pdf'),
      exportFile('report.pdf', 'uploads/o/2/report.pdf'),
      exportFile('Report.PDF', 'uploads/o/3/Report.PDF'),
      exportFile(
        'report.pdf',
        'uploads/o/4/report.pdf',
        '2026-10-02T08:00:00Z'
      ),
    ]

    const response = await exportRequest()
    const entries = await unzip(Buffer.from(await response.arrayBuffer()))

    expect(
      Object.fromEntries(
        [...entries]
          .filter(([name]) => name.startsWith('files/'))
          .map(([name, bytes]) => [name, bytes.toString()])
      )
    ).toEqual({
      'files/2026-10-01/report.pdf': 'first report',
      'files/2026-10-01/report (2).pdf': 'second report',
      'files/2026-10-01/Report (3).PDF': 'third report',
      'files/2026-10-02/report.pdf': 'next day',
    })
  })

  it('skips an object that storage cannot open and exports the rest', async () => {
    const { provider } = s3Provider({
      'uploads/o/2/kept.txt': Buffer.from('kept'),
    })
    state.provider = provider
    state.files = [
      exportFile('missing.txt', 'uploads/o/1/missing.txt'),
      exportFile('kept.txt', 'uploads/o/2/kept.txt'),
    ]

    const response = await exportRequest()
    const entries = await unzip(Buffer.from(await response.arrayBuffer()))

    expect(entries.has('files/2026-10-01/missing.txt')).toBe(false)
    expect(entries.get('files/2026-10-01/kept.txt')?.toString()).toBe('kept')
    expect(entries.get('skipped-files.txt')?.toString()).toContain(
      '\nfiles/2026-10-01/missing.txt\n'
    )
  })

  it('fails instead of skipping when storage itself is failing', async () => {
    const { provider } = s3Provider({}, () => {
      throw Object.assign(new Error('Service unavailable'), {
        name: 'ServiceUnavailable',
      })
    })
    state.provider = provider
    state.files = [
      exportFile('a.txt', 'uploads/o/1/a.txt'),
      exportFile('b.txt', 'uploads/o/2/b.txt'),
    ]

    // An outage must not finish as an export with every file left out.
    const response = await exportRequest()
    await expect(response.arrayBuffer()).rejects.toThrow()
  })

  it('pages through more files than one database read returns', async () => {
    const objects: Record<string, Buffer> = {}
    state.files = []
    for (let index = 0; index < 1_203; index++) {
      const path = `uploads/o/${index}/f.txt`
      objects[path] = Buffer.from(String(index))
      state.files.push(exportFile(`f${index}.txt`, path))
    }
    state.provider = s3Provider(objects).provider

    const response = await exportRequest()
    const entries = await unzip(Buffer.from(await response.arrayBuffer()))

    const userData = JSON.parse(entries.get('user-data.json')!.toString())
    expect(userData.files).toHaveLength(1_203)
    expect(userData.files.at(-1).entry).toBe('files/2026-10-01/f1202.txt')
    expect(entries.get('files/2026-10-01/f1202.txt')?.toString()).toBe('1202')
    expect(
      [...entries.keys()].filter((name) => name.startsWith('files/'))
    ).toHaveLength(1_203)
  })

  it('fails the download instead of truncating a file when storage breaks mid-read', async () => {
    const { provider } = s3Provider({}, () =>
      Readable.from(
        (async function* () {
          yield Buffer.alloc(32 * 1024, 7)
          await delay(5)
          throw new Error('Connection reset by storage')
        })()
      )
    )
    state.provider = provider
    state.files = [exportFile('broken.bin', 'uploads/o/1/broken.bin')]

    const response = await exportRequest()
    await expect(response.arrayBuffer()).rejects.toThrow()
  })

  it('stops reading storage when the download is cancelled', async () => {
    let source: Readable | undefined
    const { provider, opened } = s3Provider({}, (path) => {
      if (path !== 'uploads/o/1/large.bin') return undefined
      // Endless, slow object: only a cancelled download ends it.
      source = new Readable({
        read() {
          setTimeout(() => this.push(randomBytes(64 * 1024)), 2)
        },
      })
      return source
    })
    state.provider = provider
    state.files = [
      exportFile('large.bin', 'uploads/o/1/large.bin'),
      exportFile('later.bin', 'uploads/o/2/later.bin'),
    ]

    const response = await exportRequest()
    const reader = response.body!.getReader()
    for (let received = 0; received < 256 * 1024;) {
      const { value } = await reader.read()
      received += value?.length ?? 0
    }
    await reader.cancel()
    await delay(50)

    expect(source?.destroyed).toBe(true)
    expect(opened).toEqual(['uploads/o/1/large.bin'])
  })

  it('stops when the client leaves before reading any of the response', async () => {
    let source: Readable | undefined
    const { provider, opened } = s3Provider({}, (path) => {
      if (path !== 'uploads/o/1/large.bin') return undefined
      source = new Readable({
        read() {
          setTimeout(() => this.push(randomBytes(64 * 1024)), 2)
        },
      })
      return source
    })
    state.provider = provider
    state.files = [
      exportFile('large.bin', 'uploads/o/1/large.bin'),
      exportFile('later.bin', 'uploads/o/2/later.bin'),
    ]

    // Leaving before the response starts, as a reload can, means nothing
    // ever reads or cancels the body. Only the request signal reports it.
    const client = new AbortController()
    const response = await GET(
      new Request('https://flare.test/api/profile/export', {
        signal: client.signal,
      })
    )
    expect(response.status).toBe(200)
    await delay(20)
    client.abort()
    await delay(50)

    expect(source?.destroyed).toBe(true)
    expect(opened).toEqual(['uploads/o/1/large.bin'])
  })

  it('reads one storage object at a time, at the pace of the download', async () => {
    const size = 8 * 1024 * 1024
    const pulled: Record<string, number> = {}
    const { provider, opened } = s3Provider({}, (path) => {
      pulled[path] = 0
      let sent = 0
      return new Readable({
        read() {
          if (sent >= size) return void this.push(null)
          const chunk = Buffer.alloc(Math.min(64 * 1024, size - sent))
          // Incompressible bytes, so compression cannot absorb the backlog.
          for (let index = 0; index < chunk.length; index += 4)
            chunk.writeUInt32LE((Math.random() * 0xffffffff) >>> 0, index)
          sent += chunk.length
          pulled[path] = sent
          this.push(chunk)
        },
      })
    })
    state.provider = provider
    state.files = [
      exportFile('one.bin', 'uploads/o/1/one.bin'),
      exportFile('two.bin', 'uploads/o/2/two.bin'),
      exportFile('three.bin', 'uploads/o/3/three.bin'),
    ]

    const response = await exportRequest()
    const reader = response.body!.getReader()
    await reader.read()
    // The client stops reading. Storage reads must stop too.
    await delay(300)
    expect(opened).toEqual(['uploads/o/1/one.bin'])
    expect(pulled['uploads/o/1/one.bin']).toBeLessThan(size)

    let total = 0
    for (;;) {
      const { done, value } = await reader.read()
      if (done) break
      total += value.length
    }
    expect(total).toBeGreaterThan(3 * size)
    expect(opened).toEqual([
      'uploads/o/1/one.bin',
      'uploads/o/2/two.bin',
      'uploads/o/3/three.bin',
    ])
  }, 30_000)

  it('keeps small files waiting in storage, not in memory, while the reader stalls', async () => {
    const objects: Record<string, Buffer> = {}
    state.files = []
    for (let index = 0; index < 6_000; index++) {
      const path = `uploads/o/${index}/f.bin`
      objects[path] = randomBytes(4 * 1024)
      state.files.push(exportFile(`f${index}.bin`, path))
    }
    const { provider, opened } = s3Provider(objects)
    state.provider = provider

    const response = await exportRequest()
    const reader = response.body!.getReader()
    await reader.read()
    await delay(300)
    // Only what the ZIP's own buffers hold (a few MB) has been read, not the
    // library: waiting for each source to end, not for its entry to be
    // written, read 5,457 of these 6,000 files.
    expect(opened.length).toBeLessThan(1_500)
    // And reading has stopped, not just slowed.
    const settled = opened.length
    await delay(500)
    expect(opened.length).toBe(settled)
    await reader.cancel()
  })

  it('names entries from the last part of a legacy saved path', async () => {
    const { provider } = s3Provider({
      'uploads/o/1/shot.png': Buffer.from('windows path'),
      'uploads/o/2/notes.txt': Buffer.from('posix path'),
    })
    state.provider = provider
    state.files = [
      exportFile('C:\\Users\\me\\shot.png', 'uploads/o/1/shot.png'),
      exportFile('photos/2026/notes.txt', 'uploads/o/2/notes.txt'),
    ]

    const response = await exportRequest()
    const entries = await unzip(Buffer.from(await response.arrayBuffer()))

    expect(entries.get('files/2026-10-01/shot.png')?.toString()).toBe(
      'windows path'
    )
    expect(entries.get('files/2026-10-01/notes.txt')?.toString()).toBe(
      'posix path'
    )
  })
})

describe('profile data export after a storage change', () => {
  it('reads a file from the storage its record names, not the current one', async () => {
    await mkdir(join(root, 'uploads/o/1'), { recursive: true })
    await writeFile(join(root, 'uploads/o/1/before.txt'), 'kept on disk')
    const { provider, opened } = s3Provider({
      'uploads/o/2/after.txt': Buffer.from('in the bucket'),
    })
    state.provider = provider
    state.files = [
      {
        ...exportFile('before.txt', 'uploads/o/1/before.txt'),
        storageTarget: { provider: 'local' },
      },
      exportFile('after.txt', 'uploads/o/2/after.txt'),
    ]

    const response = await exportRequest()
    const entries = await unzip(Buffer.from(await response.arrayBuffer()))

    expect(entries.get('files/2026-10-01/before.txt')?.toString()).toBe(
      'kept on disk'
    )
    expect(entries.get('files/2026-10-01/after.txt')?.toString()).toBe(
      'in the bucket'
    )
    expect(opened).toEqual(['uploads/o/2/after.txt'])
  })
})

describe('profile data export from local storage', () => {
  beforeEach(() => {
    state.provider = { kind: 'local' }
  })

  it('exports local files and skips missing ones', async () => {
    await mkdir(join(root, 'uploads/o/1'), { recursive: true })
    await writeFile(join(root, 'uploads/o/1/kept.txt'), 'local bytes')
    state.files = [
      exportFile('gone.txt', 'uploads/o/2/gone.txt'),
      exportFile('kept.txt', 'uploads/o/1/kept.txt'),
    ]

    const response = await exportRequest()
    const entries = await unzip(Buffer.from(await response.arrayBuffer()))

    expect(entries.has('files/2026-10-01/gone.txt')).toBe(false)
    expect(entries.get('files/2026-10-01/kept.txt')?.toString()).toBe(
      'local bytes'
    )
    expect(state.localStreams.every((stream) => stream.closed)).toBe(true)
  })

  it('fails, rather than skipping files, when local storage refuses to look', async () => {
    await mkdir(join(root, 'uploads/o/1'), { recursive: true })
    await writeFile(join(root, 'uploads/o/1/kept.txt'), 'local bytes')
    await chmod(join(root, 'uploads/o'), 0o000)
    state.files = [exportFile('kept.txt', 'uploads/o/1/kept.txt')]
    try {
      const response = await exportRequest()
      await expect(response.arrayBuffer()).rejects.toThrow()
    } finally {
      await chmod(join(root, 'uploads/o'), 0o755)
    }
  })

  it('closes the open file when the download is cancelled', async () => {
    await mkdir(join(root, 'uploads/o/1'), { recursive: true })
    await writeFile(
      join(root, 'uploads/o/1/large.bin'),
      randomBytes(16 * 1024 * 1024)
    )
    state.files = [
      exportFile('large.bin', 'uploads/o/1/large.bin'),
      exportFile('later.bin', 'uploads/o/1/later.bin'),
    ]

    const response = await exportRequest()
    const reader = response.body!.getReader()
    for (let received = 0; received < 256 * 1024;) {
      const { value } = await reader.read()
      received += value?.length ?? 0
    }
    await reader.cancel()
    await delay(50)

    expect(state.localStreams).toHaveLength(1)
    expect(state.localStreams[0].closed).toBe(true)
  })
})

// A real S3 provider and AWS SDK client against a loopback object server.
describe('profile data export through the S3 provider', () => {
  const objects = new Map<string, Buffer>()
  const requested: string[] = []
  const closed: string[] = []
  const endless = 'o/1/endless.bin'
  const server = createServer((request, response) => {
    const key = decodeURIComponent(
      (request.url ?? '').split('?')[0].replace(/^\/export-bucket\//, '')
    )
    requested.push(key)
    if (key === endless) {
      response.writeHead(200, { 'Content-Type': 'application/octet-stream' })
      const timer = setInterval(() => response.write(randomBytes(64 * 1024)), 2)
      response.on('close', () => {
        clearInterval(timer)
        closed.push(key)
      })
      return
    }
    const body = objects.get(key)
    if (!body) return void response.writeHead(404).end()
    response.writeHead(200, {
      'Content-Type': 'application/octet-stream',
      'Content-Length': String(body.length),
    })
    response.end(body)
  })
  let endpoint = ''

  beforeAll(async () => {
    server.listen(0, '127.0.0.1')
    await once(server, 'listening')
    const address = server.address()
    if (!address || typeof address === 'string')
      throw new Error('No fixture port')
    endpoint = `http://127.0.0.1:${address.port}`
  })

  afterAll(async () => {
    server.closeAllConnections()
    await new Promise<void>((resolve, reject) =>
      server.close((error) => (error ? reject(error) : resolve()))
    )
  })

  beforeEach(() => {
    requested.length = 0
    closed.length = 0
    state.provider = new S3StorageProvider({
      bucket: 'export-bucket',
      region: 'us-east-1',
      accessKeyId: 'public-test-key',
      secretAccessKey: 'public-test-secret',
      endpoint,
      forcePathStyle: true,
    })
  })

  it('archives object bodies read through the SDK', async () => {
    objects.set('o/1/audit-proof.html', Buffer.from('<p>proof</p>'))
    objects.set('o/2/photo.jpg', randomBytes(300 * 1024))
    state.files = [
      exportFile(
        '../../../public/audit-proof.html',
        'uploads/o/1/audit-proof.html'
      ),
      exportFile('photo.jpg', 'uploads/o/2/photo.jpg'),
    ]

    const response = await exportRequest()
    const entries = await unzip(Buffer.from(await response.arrayBuffer()))

    expect(entries.get('files/2026-10-01/audit-proof.html')).toEqual(
      objects.get('o/1/audit-proof.html')
    )
    expect(entries.get('files/2026-10-01/photo.jpg')).toEqual(
      objects.get('o/2/photo.jpg')
    )
    expect(await readdir(join(root, 'public'))).toEqual([])
    expect(requested).toEqual(['o/1/audit-proof.html', 'o/2/photo.jpg'])
  })

  it('closes the S3 request when the download is cancelled', async () => {
    objects.set('o/2/later.bin', Buffer.from('later'))
    state.files = [
      exportFile('endless.bin', `uploads/${endless}`),
      exportFile('later.bin', 'uploads/o/2/later.bin'),
    ]

    const response = await exportRequest()
    const reader = response.body!.getReader()
    for (let received = 0; received < 256 * 1024;) {
      const { value } = await reader.read()
      received += value?.length ?? 0
    }
    await reader.cancel()
    for (let wait = 0; wait < 100 && !closed.length; wait++) await delay(10)

    expect(closed).toEqual([endless])
    expect(requested).toEqual([endless])
  })
})

describe('the export archive', () => {
  const account = {
    id: 'export-owner',
    name: 'Export Owner',
    email: 'owner@example.test',
    createdAt: new Date('2026-01-01T00:00:00Z'),
    updatedAt: new Date('2026-01-01T00:00:00Z'),
  }

  it('counts as complete only once the ZIP has closed', async () => {
    const { accountArchive } = await import('@/lib/users/export-archive')
    state.files = [exportFile('a.txt', 'uploads/o/1/a.txt')]
    const { provider } = s3Provider({ 'uploads/o/1/a.txt': Buffer.from('a') })
    const options = { storage: provider as never, snapshotAt: new Date() }

    const whole = accountArchive(account, {
      ...options,
      signal: new AbortController().signal,
    })
    for await (const _chunk of whole.archive);
    expect(whole.complete()).toBe(true)

    // Cancelled: the stream may end quietly, but the ZIP isn't whole.
    const cancel = new AbortController()
    const cut = accountArchive(account, { ...options, signal: cancel.signal })
    cancel.abort()
    for await (const _chunk of cut.archive);
    expect(cut.complete()).toBe(false)
  })

  it('fails the next run while a local read the volume never answered is outstanding', async () => {
    const { accountArchive } = await import('@/lib/users/export-archive')
    state.files = [exportFile('a.txt', 'uploads/o/1/a.txt')]
    const options = {
      storage: { kind: 'local' } as never,
      snapshotAt: new Date(),
    }
    let answer = () => {}
    state.hangStat = new Promise<never>((_, reject) => {
      answer = () =>
        reject(Object.assign(new Error('gone'), { code: 'ENOENT' }))
    })
    try {
      const cancel = new AbortController()
      const stuck = accountArchive(account, {
        ...options,
        signal: cancel.signal,
      })
      void (async () => {
        for await (const _chunk of stuck.archive);
      })().catch(() => {})
      await delay(50)
      // The stall watchdog stops the run; the volume still hasn't answered.
      cancel.abort(new Error('stalled'))
      await delay(10)
      state.hangStat = null
      const next = accountArchive(account, {
        ...options,
        signal: new AbortController().signal,
      })
      await expect(
        (async () => {
          for await (const _chunk of next.archive);
        })()
      ).rejects.toThrow('has not answered an earlier request')
    } finally {
      answer()
      state.hangStat = null
      await delay(10)
    }
  })

  it('settles and removes its spool when stopped while finishing', async () => {
    const { accountArchive } = await import('@/lib/users/export-archive')
    state.files = [exportFile('a.txt', 'uploads/o/1/a.txt')]
    const { provider } = s3Provider({ 'uploads/o/1/a.txt': Buffer.from('a') })
    const cancel = new AbortController()
    const built = accountArchive(account, {
      storage: provider as never,
      snapshotAt: new Date(),
      signal: cancel.signal,
    })
    // Stopped just as it starts closing the spool, before user-data.json.
    let stage = built.progress.stage
    Object.defineProperty(built.progress, 'stage', {
      get: () => stage,
      set: (next) => {
        stage = next
        if (next === 'finishing') cancel.abort()
      },
    })
    // The worker's upload stops on the same signal; only the spool is checked.
    built.archive.resume()
    const spools = async () =>
      (await readdir(tmpdir())).filter((name) =>
        name.startsWith(`flare-export-${process.pid}-`)
      )
    await vi.waitFor(() => expect(cancel.signal.aborted).toBe(true))
    await vi.waitFor(async () => expect(await spools()).toEqual([]))
    expect(built.complete()).toBe(false)
  })

  it('removes spools a stopped process left, but not a running one’s', async () => {
    const { removeAbandonedSpools } = await import('@/lib/users/export-archive')
    // Same PID as this process but not its own: a crash before a restart.
    const stale = join(tmpdir(), `flare-export-${process.pid}-stale`)
    const live = join(tmpdir(), `flare-export-${process.ppid}-live`)
    await mkdir(stale, { recursive: true })
    await mkdir(live, { recursive: true })
    try {
      await removeAbandonedSpools()
      expect(existsSync(stale)).toBe(false)
      expect(existsSync(live)).toBe(true)
    } finally {
      await rm(stale, { recursive: true, force: true })
      await rm(live, { recursive: true, force: true })
    }
  })

  it('answers HEAD /api/profile/export without building a ZIP and does not hold stream slots while preparing', async () => {
    const getFileStream = vi.fn()
    state.provider = { kind: 's3', getFileStream }
    const head = await GET(
      new Request('https://flare.test/api/profile/export', { method: 'HEAD' })
    )
    expect(head.status).toBe(200)
    expect(head.headers.get('content-type')).toBe('application/zip')
    expect(getFileStream).not.toHaveBeenCalled()

    // LocalStorageProvider.getFileSize must respect caller abort even on a hung stat().
    const { LocalStorageProvider } =
      await import('@/lib/storage/providers/local')
    let releaseHang!: () => void
    state.hangStat = new Promise<never>(() => {
      releaseHang = () => {
        state.hangStat = null
      }
    })
    try {
      const local = new LocalStorageProvider()
      const started = Date.now()
      await expect(
        local.getFileSize('uploads/stuck.bin', AbortSignal.timeout(50))
      ).rejects.toMatchObject({ name: 'TimeoutError' })
      expect(Date.now() - started).toBeLessThan(500)
    } finally {
      releaseHang()
    }

    // Cancelled exportAccountData during preparation must not hold stream slots,
    // including when the caller aborts in the same turn a queued slot is granted.
    const { exportAccountData } = await import('@/lib/users/export')
    const { FILE_STREAM_LIMITS, acquireFileStreamSlot } =
      await import('@/lib/files/stream-guard')
    const abort = new AbortController()
    abort.abort(new Error('client left'))
    await expect(
      exportAccountData('export-owner', { signal: abort.signal })
    ).rejects.toThrow('client left')

    const held: (() => void)[] = []
    try {
      for (let i = 0; i < FILE_STREAM_LIMITS.perRequester; i++) {
        const slot = await acquireFileStreamSlot('user:export-owner')
        expect(typeof slot).toBe('function')
        held.push(slot as () => void)
      }
      const raceAbort = new AbortController()
      const queuedExport = exportAccountData('export-owner', {
        signal: raceAbort.signal,
      })
      await new Promise((resolve) => setTimeout(resolve, 15))
      held.pop()!()
      raceAbort.abort(new Error('same-turn abort'))
      await expect(queuedExport).rejects.toThrow('same-turn abort')
    } finally {
      for (const release of held) release()
    }

    const slots: (() => void)[] = []
    try {
      for (let i = 0; i < FILE_STREAM_LIMITS.perRequester; i++) {
        const slot = await acquireFileStreamSlot('user:export-owner')
        expect(typeof slot).toBe('function')
        slots.push(slot as () => void)
      }
    } finally {
      for (const release of slots) release()
    }
  })
})
