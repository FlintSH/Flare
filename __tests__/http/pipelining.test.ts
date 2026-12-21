import { createApp } from '@/server/app'
import { createHash } from 'node:crypto'
import { once } from 'node:events'
import { createReadStream } from 'node:fs'
import { mkdtemp, rm, stat, writeFile } from 'node:fs/promises'
import { connect } from 'node:net'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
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

// A client may send several requests on one connection before reading any
// answer (HTTP/1.1 pipelining). Bun 1.4.2 answered none of them once the first
// was answered asynchronously, and closed the connection; Bun 1.5.0 answers
// each in order. Like content-length.test.ts, this runs on Bun (CI's "Bun
// Runtime Tests" step) and is skipped under Node.
const onBun = typeof Bun !== 'undefined'

const mocks = vi.hoisted(() => ({
  file: null as null | Record<string, unknown>,
  storage: null as unknown,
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
      file: { findUnique: find, findFirst: find, update: async () => ({}) },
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
const file = Buffer.alloc(50_000).map((_, i) => i % 251)

type Answer = { status: number; headers: Map<string, string>; body: Buffer }

/** The complete HTTP/1.1 answers at the start of what one connection received. */
function answers(raw: Buffer): Answer[] {
  const out: Answer[] = []
  let at = 0
  for (;;) {
    const headEnd = raw.indexOf('\r\n\r\n', at)
    if (headEnd < 0) return out
    const [statusLine, ...lines] = raw
      .subarray(at, headEnd)
      .toString('latin1')
      .split('\r\n')
    const headers = new Map<string, string>()
    for (const line of lines) {
      const colon = line.indexOf(':')
      headers.set(
        line.slice(0, colon).toLowerCase(),
        line.slice(colon + 1).trim()
      )
    }
    let next = headEnd + 4
    let body: Buffer
    if (headers.get('transfer-encoding') === 'chunked') {
      const parts: Buffer[] = []
      for (;;) {
        const sizeEnd = raw.indexOf('\r\n', next)
        if (sizeEnd < 0) return out
        const size = parseInt(
          raw.subarray(next, sizeEnd).toString('latin1'),
          16
        )
        if (sizeEnd + 2 + size + 2 > raw.length) return out
        parts.push(raw.subarray(sizeEnd + 2, sizeEnd + 2 + size))
        next = sizeEnd + 2 + size + 2
        if (!size) break
      }
      body = Buffer.concat(parts)
    } else {
      const length = Number(headers.get('content-length') ?? 0)
      if (next + length > raw.length) return out
      body = raw.subarray(next, next + length)
      next += length
    }
    out.push({ status: Number(statusLine.split(' ')[1]), headers, body })
    at = next
  }
}

/** Sends every request in one write on one connection, then reads the answers. */
async function pipelined(paths: string[]) {
  const socket = connect(port, '127.0.0.1')
  await once(socket, 'connect')
  const chunks: Buffer[] = []
  let closed = false
  const settled = new Promise<void>((resolve) => {
    socket.on('data', (chunk: Buffer) => {
      chunks.push(chunk)
      if (answers(Buffer.concat(chunks)).length >= paths.length) resolve()
    })
    socket.on('close', () => {
      closed = true
      resolve()
    })
    setTimeout(resolve, 5_000)
  })
  socket.write(
    paths
      .map((path) => `GET ${path} HTTP/1.1\r\nHost: 127.0.0.1:${port}\r\n\r\n`)
      .join('')
  )
  await settled
  socket.destroy()
  return { answers: answers(Buffer.concat(chunks)), closed }
}

const sha = (bytes: Uint8Array) =>
  createHash('sha256').update(bytes).digest('hex')

beforeAll(async () => {
  if (!onBun) return
  root = await mkdtemp(join(tmpdir(), 'flare-pipelining-'))
  await writeFile(join(root, 'file.bin'), file)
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
  const at = (path: string) => join(root, path)
  mocks.storage = {
    kind: 'local',
    localPath: at,
    getFileSize: async (path: string) => (await stat(at(path))).size,
    getFileStream: async (
      path: string,
      range?: { start?: number; end?: number },
      signal?: AbortSignal
    ) => createReadStream(at(path), { ...range, signal }),
    getDownloadUrl: async () => null,
    getPublicUrl: async () => null,
  }
  mocks.file = {
    id: 'file-file.bin',
    name: 'file.bin',
    urlPath: '/owner/file.bin',
    path: 'file.bin',
    mimeType: 'application/octet-stream',
    userId: 'owner',
    visibility: 'PUBLIC',
    password: null,
    size: file.length,
  }
})

describe.skipIf(!onBun)('pipelined requests', () => {
  it('answers every request sent in one write, in order', async () => {
    const result = await pipelined([
      '/api/health',
      '/api/files/owner/file.bin',
      '/api/health',
    ])
    expect(result.answers.map(({ status }) => status)).toEqual([200, 200, 200])
    const [first, download, last] = result.answers
    expect(JSON.parse(first.body.toString())).toMatchObject({
      data: { status: 'ok' },
    })
    expect(download.headers.get('content-length')).toBe(String(file.length))
    expect(sha(download.body)).toBe(sha(file))
    expect(JSON.parse(last.body.toString())).toMatchObject({
      data: { status: 'ok' },
    })
    expect(result.closed).toBe(false)
  }, 10_000)
})
