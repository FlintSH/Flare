import { type ConnectionLimits, listen } from '@/server/connections'
import { startNodeFallbackServer } from '@/server/node-fallback'
import { type ChildProcess, spawn } from 'node:child_process'
import { connect, createServer } from 'node:net'
import { setTimeout as sleep } from 'node:timers/promises'
import {
  afterAll,
  afterEach,
  beforeAll,
  describe,
  expect,
  it,
  vi,
} from 'vitest'

import { clientIp } from '@/lib/security/client-ip'

// Bun checks idle connections about every 4 seconds, so a connection under
// an 8-second limit closes 8 to 12 seconds after data last moved.
const LIMITS: ConnectionLimits = { idleSeconds: 8, bodySeconds: 16 }
const TIMER_STEP_MS = 4_000
const LONGER_THAN_IDLE_MS = LIMITS.idleSeconds * 1_000 + TIMER_STEP_MS + 1_000

async function canListenOn(address: string) {
  const probe = createServer()
  return new Promise<boolean>((resolve) => {
    probe.once('error', () => resolve(false))
    probe.listen(0, address, () => probe.close(() => resolve(true)))
  })
}

/** The fixture server under Bun, which production runs on. */
async function startFixture(): Promise<{ port: number; child: ChildProcess }> {
  const child = spawn(
    'bun',
    ['__tests__/fixtures/connection-server.ts', JSON.stringify(LIMITS)],
    { cwd: process.cwd(), stdio: ['ignore', 'pipe', 'pipe'] }
  )
  let output = ''
  const port = await new Promise<number>((resolve, reject) => {
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`The fixture server did not start: ${output}`))
    }, 15_000)
    const read = (chunk: Buffer) => {
      output += chunk.toString()
      const match = /\{"port":(\d+)\}/.exec(output)
      if (match) {
        clearTimeout(timer)
        resolve(Number(match[1]))
      }
    }
    child.stdout?.on('data', read)
    child.stderr?.on('data', read)
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(new Error(`The fixture server exited (${code}): ${output}`))
    })
  })
  return { port, child }
}

/**
 * A raw connection, so the test decides when each byte goes out. Resolves
 * with everything the server sent once the server closes it.
 */
function openConnection(port: number) {
  const socket = connect(port, '127.0.0.1')
  const started = Date.now()
  let received = ''
  socket.setEncoding('latin1')
  socket.on('data', (chunk: string) => {
    received += chunk
  })
  socket.on('error', () => {})
  const closed = new Promise<{ received: string; afterMs: number }>(
    (resolve) => {
      socket.once('close', () =>
        resolve({ received, afterMs: Date.now() - started })
      )
    }
  )
  return { socket, closed }
}

function postHead(path: string, length: number, keepAlive = false) {
  return [
    `POST ${path} HTTP/1.1`,
    'Host: flare.test',
    `Content-Length: ${length}`,
    ...(keepAlive ? [] : ['Connection: close']),
    '',
    '',
  ].join('\r\n')
}

describe.concurrent('Flare request handler under Bun', () => {
  let port: number
  let child: ChildProcess

  beforeAll(async () => {
    ;({ port, child } = await startFixture())
  }, 20_000)

  afterAll(() => {
    child?.kill('SIGKILL')
  })

  it('gives a request without X-Forwarded-For the address it came from', async () => {
    const ip = (headers?: Record<string, string>) =>
      fetch(`http://127.0.0.1:${port}/ip`, { headers }).then((response) =>
        response.text()
      )
    expect(await ip()).toBe('127.0.0.1')
    // A proxy's header, or one a direct client sends, is kept as it was.
    expect(await ip({ 'x-forwarded-for': '198.51.100.7' })).toBe('198.51.100.7')
    if (await canListenOn('::1')) {
      const response = await fetch(`http://[::1]:${port}/ip`)
      expect(await response.text()).toBe('::1')
    }
  })

  it('lets Flare take longer than the idle limit to answer', async () => {
    const response = await fetch(
      `http://127.0.0.1:${port}/wait/${LONGER_THAN_IDLE_MS}`
    )
    expect(response.status).toBe(200)
    expect(await response.text()).toBe('done')
  }, 30_000)

  it.each(['/bytes', '/stream'])(
    'lets a body pause for longer than the idle limit while it arrives (%s)',
    async (path) => {
      const connection = openConnection(port)
      connection.socket.write(postHead(path, 2048) + 'a'.repeat(1024))
      await sleep(LONGER_THAN_IDLE_MS)
      connection.socket.write('b'.repeat(1024))
      const { received } = await connection.closed
      expect(received).toMatch(/^HTTP\/1\.1 200 /)
      expect(received).toMatch(/\r\n\r\n2048$/)
    },
    30_000
  )

  it('closes a connection whose body stops arriving once the body limit is over', async () => {
    const connection = openConnection(port)
    connection.socket.write(postHead('/bytes', 2048) + 'a'.repeat(1024))
    const { received, afterMs } = await connection.closed
    expect(received).toBe('')
    expect(afterMs).toBeGreaterThanOrEqual(LIMITS.bodySeconds * 1_000 - 500)
    expect(afterMs).toBeLessThan(
      (LIMITS.bodySeconds + LIMITS.idleSeconds) * 1_000 + 2 * TIMER_STEP_MS
    )
  }, 45_000)

  it.each([
    ['GET', 'GET /wait/0 HTTP/1.1\r\nHost: flare.test\r\n\r\n'],
    ['POST', postHead('/bytes', 4, true) + 'body'],
  ])(
    'closes a kept-alive connection after the idle limit once a %s is answered',
    async (_method, request) => {
      const connection = openConnection(port)
      connection.socket.write(request)
      const { received, afterMs } = await connection.closed
      expect(received).toMatch(/^HTTP\/1\.1 200 /)
      expect(afterMs).toBeGreaterThanOrEqual(
        LIMITS.idleSeconds * 1_000 - TIMER_STEP_MS
      )
      expect(afterMs).toBeLessThan(
        LIMITS.idleSeconds * 1_000 + 2 * TIMER_STEP_MS
      )
    },
    30_000
  )
})

describe('listen address', () => {
  afterEach(() => {
    vi.unstubAllEnvs()
  })

  function failWith(code: string) {
    return Object.assign(new Error(code), { code })
  }

  it('uses IPv4 alone where the system has no IPv6', () => {
    vi.stubEnv('FLARE_LISTEN_HOST', '')
    const tried: string[] = []
    const hostname = listen((name) => {
      tried.push(name)
      if (name === '::') throw failWith('EAFNOSUPPORT')
      return name
    })
    expect(hostname).toBe('0.0.0.0')
    expect(tried).toEqual(['::', '0.0.0.0'])
  })

  it('reports a port in use instead of falling back to IPv4', () => {
    vi.stubEnv('FLARE_LISTEN_HOST', '')
    const tried: string[] = []
    expect(() =>
      listen((name) => {
        tried.push(name)
        throw failWith('EADDRINUSE')
      })
    ).toThrow('EADDRINUSE')
    expect(tried).toEqual(['::'])
  })

  it('listens on the one address FLARE_LISTEN_HOST names', () => {
    vi.stubEnv('FLARE_LISTEN_HOST', '[::1]')
    vi.stubEnv('HOSTNAME', '127.0.0.1')
    expect(listen((name) => name)).toBe('::1')
  })

  // The 3.2.0 image listened on an address in HOSTNAME alone, so ignoring one
  // would open a port that was local before the update.
  it.each(['127.0.0.1', '::1', '10.0.0.5'])(
    'listens on an address in HOSTNAME alone (%s)',
    (address) => {
      vi.stubEnv('FLARE_LISTEN_HOST', '')
      vi.stubEnv('HOSTNAME', address)
      expect(listen((name) => name)).toBe(address)
    }
  )

  it.each(['0.0.0.0', '::', '', 'flare-server', '3f2a9c1d5b7e', 'localhost'])(
    'listens on every address when HOSTNAME is "%s"',
    (value) => {
      vi.stubEnv('FLARE_LISTEN_HOST', '')
      vi.stubEnv('HOSTNAME', value)
      expect(listen((name) => name)).toBe('::')
    }
  )
})

describe('Node fallback server', () => {
  it('gives a request without X-Forwarded-For the address it came from', async () => {
    const server = await startNodeFallbackServer(
      (request) => new Response(clientIp(request.headers) ?? 'none'),
      0,
      '127.0.0.1'
    )
    try {
      const ip = (headers?: Record<string, string>) =>
        fetch(`http://127.0.0.1:${server.port}/`, { headers }).then(
          (response) => response.text()
        )
      expect(await ip()).toBe('127.0.0.1')
      expect(await ip({ 'x-forwarded-for': '198.51.100.7' })).toBe(
        '198.51.100.7'
      )
    } finally {
      await server.stop(true)
    }
  })
})
