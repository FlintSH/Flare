import { STALL_MS } from '@/server/delivery'
import { type ChildProcess, spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { mkdir, mkdtemp, rm, writeFile } from 'node:fs/promises'
import {
  type IncomingHttpHeaders,
  type IncomingMessage,
  request,
} from 'node:http'
import { type AddressInfo, createServer } from 'node:net'
import os from 'node:os'
import path from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { testDatabaseUrl } from '../helpers/database'

// Runs Flare's real server entry under Bun, as production does, against a
// migrated database.
const databaseUrl = testDatabaseUrl('server')
const suite = databaseUrl ? describe : describe.skip

const ENTRY = path.resolve('server/index.ts')
const STRAY_ERRORS = path.resolve('__tests__/fixtures/stray-errors.ts')

interface Flare {
  port: number
  child: ChildProcess
  output: () => string
  exited: Promise<number | null>
  directory: string
}

async function freePort() {
  const probe = createServer()
  await new Promise<void>((resolve) => probe.listen(0, '127.0.0.1', resolve))
  const { port } = probe.address() as AddressInfo
  await new Promise((resolve) => probe.close(resolve))
  return port
}

async function canListenOn(address: string) {
  const probe = createServer()
  return new Promise<boolean>((resolve) => {
    probe.once('error', () => resolve(false))
    probe.listen(0, address, () => probe.close(() => resolve(true)))
  })
}

async function startFlare(
  env: Record<string, string> = {},
  preload?: string,
  cwd?: string
): Promise<Flare> {
  const port = await freePort()
  // Uploads and temporary files go to a folder of the test's own, and
  // empty model folders keep OCR and visual search from downloading.
  const directory = await mkdtemp(path.join(os.tmpdir(), 'flare-entry-'))
  const models = path.join(directory, 'models')
  await mkdir(models)
  const child = spawn(
    'bun',
    [...(preload ? ['--preload', preload] : []), ENTRY],
    {
      cwd: cwd ?? directory,
      env: {
        PATH: process.env.PATH,
        HOME: process.env.HOME,
        NODE_ENV: 'production',
        PORT: String(port),
        DATABASE_URL: databaseUrl!,
        NEXTAUTH_URL: `http://localhost:${port}`,
        NEXTAUTH_SECRET: 'server-entry-test-secret-for-a-disposable-database',
        FLARE_OCR_MODEL_DIR: models,
        FLARE_VISUAL_SEARCH_MODEL_DIR: models,
        // A machine's name, as login shells and container runtimes set it.
        // It has no address: Flare must not try to listen on it.
        HOSTNAME: 'flare-entry-test.invalid',
        ...env,
      },
      stdio: ['ignore', 'pipe', 'pipe'],
    }
  )
  let output = ''
  child.stdout?.on('data', (chunk: Buffer) => (output += chunk.toString()))
  child.stderr?.on('data', (chunk: Buffer) => (output += chunk.toString()))
  const exited = new Promise<number | null>((resolve) =>
    child.once('exit', (code) => resolve(code))
  )
  const flare = { port, child, output: () => output, exited, directory }

  let running = true
  void exited.then(() => (running = false))
  for (const started = Date.now(); Date.now() - started < 30_000;) {
    if (!running) break
    const reply = await send(port, { path: '/api/health' }).catch(() => null)
    if (reply?.status === 200) return flare
    await sleep(100)
  }
  await stopFlare(flare)
  throw new Error(`Flare did not start:\n${output}`)
}

async function stopFlare(flare: Flare | undefined) {
  if (!flare) return
  if (flare.child.exitCode === null && flare.child.signalCode === null) {
    flare.child.kill('SIGKILL')
    await flare.exited
  }
  await rm(flare.directory, { recursive: true, force: true })
}

interface Reply {
  status: number
  headers: IncomingHttpHeaders
  body: string
}

/** One request on its own connection, with any Host and source address. */
function send(
  port: number,
  options: {
    path: string
    method?: string
    headers?: Record<string, string>
    body?: string
    host?: string
    localAddress?: string
  }
): Promise<Reply> {
  return new Promise((resolve, reject) => {
    const outgoing = request(
      {
        host: options.host ?? '127.0.0.1',
        port,
        path: options.path,
        method: options.method ?? 'GET',
        headers: options.headers,
        localAddress: options.localAddress,
        agent: false,
      },
      (response) => {
        let body = ''
        response.setEncoding('utf8')
        response.on('data', (chunk: string) => (body += chunk))
        response.on('end', () =>
          resolve({
            status: response.statusCode ?? 0,
            headers: response.headers,
            body,
          })
        )
      }
    )
    outgoing.on('error', reject)
    outgoing.end(options.body)
  })
}

// Setup allows three attempts a minute from each client address. An empty
// form fails validation, so nothing is set up.
function attemptSetup(
  port: number,
  options: { localAddress?: string; headers?: Record<string, string> } = {}
) {
  return send(port, {
    path: '/api/setup',
    method: 'POST',
    headers: { 'content-type': 'application/json', ...options.headers },
    body: '{}',
    localAddress: options.localAddress,
  }).then((reply) => reply.status)
}

function passkeyOptions(port: number, headers: Record<string, string>) {
  return send(port, {
    path: '/api/auth/passkeys/options',
    method: 'POST',
    headers,
  }).then((reply) => reply.status)
}

suite('Flare server entry under Bun', () => {
  let flare: Flare

  beforeAll(async () => {
    flare = await startFlare()
  }, 40_000)

  afterAll(() => stopFlare(flare))

  it('listens on every IPv4 and IPv6 address when HOSTNAME is a name', async () => {
    expect((await send(flare.port, { path: '/api/health' })).status).toBe(200)
    if (await canListenOn('::1')) {
      const reply = await send(flare.port, { path: '/api/health', host: '::1' })
      expect(reply.status).toBe(200)
    }
  })

  it('counts each client that connects directly as itself', async (context) => {
    if (!(await canListenOn('127.0.0.2'))) context.skip()
    const first = []
    for (let attempt = 0; attempt < 4; attempt++)
      first.push(await attemptSetup(flare.port, { localAddress: '127.0.0.2' }))
    expect(first).toEqual([400, 400, 400, 429])
    expect(await attemptSetup(flare.port, { localAddress: '127.0.0.3' })).toBe(
      400
    )
  })

  it('counts a client behind a proxy by the X-Forwarded-For it sends', async (context) => {
    if (!(await canListenOn('127.0.0.4'))) context.skip()
    const proxied = {
      localAddress: '127.0.0.4',
      headers: { 'x-forwarded-for': '198.51.100.9' },
    }
    for (let attempt = 0; attempt < 3; attempt++)
      expect(await attemptSetup(flare.port, proxied)).toBe(400)
    expect(await attemptSetup(flare.port, proxied)).toBe(429)
    expect(await attemptSetup(flare.port, { localAddress: '127.0.0.4' })).toBe(
      400
    )
  })

  it('sends a signed-out visitor to sign-in with a relative Location', async () => {
    const reply = await send(flare.port, {
      path: '/dashboard',
      headers: { host: 'files.example.test', 'x-forwarded-proto': 'https' },
    })
    expect(reply.status).toBe(307)
    expect(reply.headers.location).toBe('/auth/login')
  })

  it('takes writes from the address it listens on and never from Host', async () => {
    const own = `localhost:${flare.port}`
    expect(await passkeyOptions(flare.port, { origin: `http://${own}` })).toBe(
      200
    )
    expect(
      await passkeyOptions(flare.port, {
        origin: `https://${own}`,
        'x-forwarded-proto': 'https',
      })
    ).toBe(200)
    expect(
      await passkeyOptions(flare.port, {
        host: 'evil.example',
        origin: 'http://evil.example',
      })
    ).toBe(403)
    expect(
      await passkeyOptions(flare.port, {
        host: `127.0.0.1:${flare.port}`,
        origin: `http://127.0.0.1:${flare.port}`,
      })
    ).toBe(403)
  })
})

// Each shutdown case owns its server, port and files. Let the real request
// and download deadlines run side by side.
suite.concurrent('Flare server entry on SIGTERM', () => {
  let flare: Flare | undefined

  afterAll(() => stopFlare(flare))

  it('finishes the requests in flight, however long they take, then exits', async () => {
    flare = await startFlare()
    const { port } = flare
    const body = '{"admin":{}}'
    const reply = new Promise<number>((resolve, reject) => {
      const outgoing = request(
        {
          host: '127.0.0.1',
          port,
          path: '/api/setup',
          method: 'POST',
          headers: {
            'content-type': 'application/json',
            'content-length': String(body.length),
          },
          agent: false,
        },
        (response) => {
          response.resume()
          response.on('end', () => resolve(response.statusCode ?? 0))
        }
      )
      outgoing.on('error', reject)
      outgoing.write(body.slice(0, 1))
      // The rest of the body comes 12 seconds later: longer than the
      // 10 seconds the server used to allow after SIGTERM.
      setTimeout(() => outgoing.end(body.slice(1)), 12_000)
    })
    await sleep(500)
    flare.child.kill('SIGTERM')
    await sleep(500)
    await expect(send(port, { path: '/api/health' })).rejects.toThrow()

    expect(await reply).toBe(400)
    expect(await flare.exited).toBe(0)
  }, 60_000)
})

const MiB = 1024 * 1024

/**
 * A file of `size` random bytes that Flare serves at `/assets/{name}` with
 * `Bun.file`, as it sends stored files.
 */
async function servedAsset(flare: Flare, name: string, size: number) {
  const assets = path.join(flare.directory, 'dist', 'client', 'assets')
  await mkdir(assets, { recursive: true })
  await writeFile(path.join(assets, name), randomBytes(size))
  return `/assets/${name}`
}

/**
 * Downloads `pathname` on a connection of its own, reading `rate` bytes a
 * second, and stops once `stopAt` bytes have arrived until `resume` is called.
 */
function slowDownload(
  port: number,
  pathname: string,
  { rate, stopAt = Number.POSITIVE_INFINITY }: { rate: number; stopAt?: number }
) {
  let received = 0
  let incoming: IncomingMessage | undefined
  let reachedStop: () => void = () => {}
  const stopped = new Promise<void>((resolve) => (reachedStop = resolve))
  const finished = new Promise<number>((resolve, reject) => {
    const outgoing = request(
      { host: '127.0.0.1', port, path: pathname, agent: false },
      (response) => {
        incoming = response
        response.on('data', (chunk: Buffer) => {
          received += chunk.length
          response.pause()
          if (received >= stopAt) return reachedStop()
          setTimeout(() => response.resume(), (chunk.length / rate) * 1000)
        })
        response.on('end', () => resolve(received))
        response.on('error', reject)
      }
    )
    outgoing.on('error', reject)
    outgoing.end()
  })
  return {
    finished,
    stopped,
    received: () => received,
    resume: () => {
      stopAt = Number.POSITIVE_INFINITY
      incoming?.resume()
    },
    close: () => incoming?.destroy(),
  }
}

suite.concurrent('Flare server entry on SIGTERM during a download', () => {
  const started: Flare[] = []

  afterAll(() => Promise.all(started.map(stopFlare)))

  it('exits only after the client has the whole download', async () => {
    const flare = await startFlare()
    started.push(flare)
    const size = 16 * MiB
    const asset = await servedAsset(flare, 'delivery.bin', size)
    // The client leaves the last 256 KiB in the kernel's buffers, where Flare
    // has sent them but nobody has read them.
    const download = slowDownload(flare.port, asset, {
      rate: 4 * MiB,
      stopAt: size - MiB / 4,
    })
    while (download.received() < MiB) await sleep(20)
    flare.child.kill('SIGTERM')

    await download.stopped
    const running = () => flare.child.exitCode === null
    const waiting = /Waiting for 1 connection to finish/
    while (running() && !waiting.test(flare.output())) await sleep(20)
    expect(flare.output()).toMatch(waiting)
    // Ten of Flare's checks, and well within the 5 seconds it allows a client
    // that stops reading.
    await sleep(1000)
    expect(download.received()).toBeLessThan(size)
    expect(running(), 'Flare exited before the client had the file').toBe(true)

    download.resume()
    expect(await download.finished).toBe(size)
    expect(await flare.exited).toBe(0)
    expect(flare.output()).not.toMatch(/Stopped waiting/)
  }, 60_000)

  it('stops waiting for a client that stops reading', async () => {
    const flare = await startFlare()
    started.push(flare)
    const size = 8 * MiB
    const asset = await servedAsset(flare, 'stalled.bin', size)
    // The last 256 KiB fit in the kernel's buffers however small it keeps
    // them, so Flare's stop finishes sending and then waits on a client that
    // never reads them. Bytes that didn't fit would keep the request in
    // flight, and the stop waiting for it.
    const download = slowDownload(flare.port, asset, {
      rate: 64 * MiB,
      stopAt: size - MiB / 4,
    })
    await download.stopped
    await sleep(200)
    const signalled = Date.now()
    flare.child.kill('SIGTERM')

    const exit = await Promise.race([
      flare.exited,
      sleep(30_000, 'still running'),
    ])
    expect(exit, flare.output()).toBe(0)
    const waited = Date.now() - signalled
    download.close()
    expect(waited).toBeGreaterThanOrEqual(STALL_MS - 500)
    expect(waited).toBeLessThan(STALL_MS + 3000)
    expect(flare.output()).toMatch(
      /Stopped waiting after 5 seconds without progress: 1 connection still open/
    )
  }, 60_000)
})

suite('Flare server entry with FLARE_LISTEN_HOST and AUTH_SECRET', () => {
  let flare: Flare

  beforeAll(async () => {
    flare = await startFlare(
      {
        FLARE_LISTEN_HOST: '127.0.0.1',
        NEXTAUTH_SECRET: '',
        AUTH_SECRET: 'server-entry-test-secret-for-a-disposable-database',
      },
      STRAY_ERRORS
    )
  }, 40_000)

  afterAll(() => stopFlare(flare))

  it('listens on that address only', async (context) => {
    expect((await send(flare.port, { path: '/api/health' })).status).toBe(200)
    if (!(await canListenOn('::1'))) context.skip()
    await expect(
      send(flare.port, { path: '/api/health', host: '::1' })
    ).rejects.toThrow()
  })

  it('takes AUTH_SECRET as the session secret when NEXTAUTH_SECRET is empty', async () => {
    await expect
      .poll(flare.output, { timeout: 10_000 })
      .toContain('Startup tasks completed')
    expect(flare.output()).not.toContain('NEXTAUTH_SECRET is not set')
  }, 15_000)

  it('logs a stray error or rejection and keeps serving', async () => {
    flare.child.kill('SIGUSR2')
    // The two arrive in either order.
    const logged = () =>
      /Uncaught exception/.test(flare.output()) &&
      /Unhandled promise rejection/.test(flare.output())
    for (let tries = 0; tries < 50 && !logged(); tries++) await sleep(100)
    expect(flare.output()).toMatch(/Uncaught exception/)
    expect(flare.output()).toMatch(/Unhandled promise rejection/)
    expect((await send(flare.port, { path: '/api/health' })).status).toBe(200)
  })
})

suite('Flare server entry in development', () => {
  let flare: Flare | undefined

  afterAll(() => stopFlare(flare))

  it('serves pages, modules and hot reload on one port, then exits on SIGTERM', async () => {
    // Vite reads its settings and modules from the repository.
    flare = await startFlare(
      { NODE_ENV: 'development' },
      undefined,
      process.cwd()
    )
    const { port } = flare
    const page = await send(port, { path: '/setup' })
    expect(page.status).toBe(200)
    expect(page.body).toContain('/client/main.tsx')

    const script = await send(port, { path: '/client/main.tsx' })
    expect(script.status).toBe(200)
    expect(script.headers['content-type']).toContain('javascript')

    const hotReload = new WebSocket(`ws://127.0.0.1:${port}/`, 'vite-hmr')
    const greeting = await new Promise((resolve, reject) => {
      hotReload.onmessage = (event) => resolve(event.data)
      hotReload.onerror = reject
    })
    expect(greeting).toBe('{"type":"connected"}')

    flare.child.kill('SIGTERM')
    expect(await flare.exited, flare.output()).toBe(0)
  }, 60_000)
})
