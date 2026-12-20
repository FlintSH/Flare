import { Hono } from 'hono'
import { spawn } from 'node:child_process'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { parseByteRange } from '@/lib/http/byte-range'

const PAYLOAD = Buffer.from('0123456789abcdef', 'utf8')

function createStream(slice: Buffer): ReadableStream<Uint8Array> {
  return new ReadableStream<Uint8Array>({
    start(controller) {
      controller.enqueue(new Uint8Array(slice))
      controller.close()
    },
  })
}

function buildTestApp(): Hono {
  const app = new Hono()

  app.get('/file', (c) => {
    const req = c.req.raw
    const baseHeaders = {
      'Content-Type': 'application/octet-stream',
      'Accept-Ranges': 'bytes',
    }

    if (req.method === 'HEAD') {
      const range = parseByteRange(req.headers.get('range'), PAYLOAD.length)
      if (range === 'unsatisfiable') {
        return new Response(null, {
          status: 416,
          headers: {
            ...baseHeaders,
            'Content-Range': `bytes */${PAYLOAD.length}`,
          },
        })
      }
      if (range) {
        return new Response(null, {
          status: 206,
          headers: {
            ...baseHeaders,
            'Content-Range': `bytes ${range.start}-${range.end}/${PAYLOAD.length}`,
            'Content-Length': String(range.end - range.start + 1),
          },
        })
      }
      return new Response(null, {
        status: 200,
        headers: { ...baseHeaders, 'Content-Length': String(PAYLOAD.length) },
      })
    }

    const range = parseByteRange(req.headers.get('range'), PAYLOAD.length)
    if (range === 'unsatisfiable') {
      return new Response(null, {
        status: 416,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes */${PAYLOAD.length}`,
        },
      })
    }
    if (range) {
      const slice = PAYLOAD.subarray(range.start, range.end + 1)
      return new Response(createStream(slice), {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': `bytes ${range.start}-${range.end}/${PAYLOAD.length}`,
          'Content-Length': String(slice.length),
        },
      })
    }

    return new Response(createStream(PAYLOAD), {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(PAYLOAD.length) },
    })
  })

  return app
}

// Inline Bun child server used when Vitest executes under Node.js so the test
// always exercises the real production Bun.serve HTTP adapter.
const BUN_CHILD_SCRIPT = `
import { Hono } from 'hono'
import { parseByteRange } from './lib/http/byte-range'

const PAYLOAD = Buffer.from('0123456789abcdef', 'utf8')
function createStream(slice) {
  return new ReadableStream({
    start(controller) {
      controller.enqueue(new Uint8Array(slice))
      controller.close()
    },
  })
}

const app = new Hono()
app.get('/file', (c) => {
  const req = c.req.raw
  const baseHeaders = {
    'Content-Type': 'application/octet-stream',
    'Accept-Ranges': 'bytes',
  }
  const range = parseByteRange(req.headers.get('range'), PAYLOAD.length)
  if (range === 'unsatisfiable') {
    return new Response(null, {
      status: 416,
      headers: { ...baseHeaders, 'Content-Range': \`bytes */\${PAYLOAD.length}\` },
    })
  }
  if (req.method === 'HEAD') {
    if (range) {
      return new Response(null, {
        status: 206,
        headers: {
          ...baseHeaders,
          'Content-Range': \`bytes \${range.start}-\${range.end}/\${PAYLOAD.length}\`,
          'Content-Length': String(range.end - range.start + 1),
        },
      })
    }
    return new Response(null, {
      status: 200,
      headers: { ...baseHeaders, 'Content-Length': String(PAYLOAD.length) },
    })
  }
  if (range) {
    const slice = PAYLOAD.subarray(range.start, range.end + 1)
    return new Response(createStream(slice), {
      status: 206,
      headers: {
        ...baseHeaders,
        'Content-Range': \`bytes \${range.start}-\${range.end}/\${PAYLOAD.length}\`,
        'Content-Length': String(slice.length),
      },
    })
  }
  return new Response(createStream(PAYLOAD), {
    status: 200,
    headers: { ...baseHeaders, 'Content-Length': String(PAYLOAD.length) },
  })
})

const server = Bun.serve({
  fetch: app.fetch,
  port: 0,
  hostname: '127.0.0.1',
})
console.log(JSON.stringify({ port: server.port }))
process.on('SIGTERM', () => {
  void server.stop(true).then(() => process.exit(0))
})
`

async function startBunTestServer(): Promise<{
  baseUrl: string
  close: () => Promise<void>
}> {
  if (typeof Bun !== 'undefined') {
    const app = buildTestApp()
    const server = Bun.serve({
      fetch: app.fetch,
      port: 0,
      hostname: '127.0.0.1',
    })
    return {
      baseUrl: `http://127.0.0.1:${server.port}`,
      close: () => server.stop(true),
    }
  }

  const child = spawn('bun', ['-e', BUN_CHILD_SCRIPT], {
    cwd: process.cwd(),
    stdio: ['ignore', 'pipe', 'pipe'],
  })

  const port = await new Promise<number>((resolve, reject) => {
    let stdout = ''
    let stderr = ''
    const timer = setTimeout(() => {
      child.kill('SIGKILL')
      reject(new Error(`Timed out starting Bun.serve test server: ${stderr}`))
    }, 10_000)

    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk.toString()
      const line = stdout.split('\n')[0]?.trim()
      if (line && stdout.includes('\n')) {
        try {
          const parsed = JSON.parse(line) as { port?: number }
          if (typeof parsed.port === 'number') {
            clearTimeout(timer)
            resolve(parsed.port)
          }
        } catch {
          // Wait for complete JSON line
        }
      }
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk.toString()
    })
    child.once('exit', (code) => {
      clearTimeout(timer)
      reject(
        new Error(
          `Bun.serve test server exited with code ${code}: ${stderr || stdout}`
        )
      )
    })
  })

  return {
    baseUrl: `http://127.0.0.1:${port}`,
    close: () =>
      new Promise<void>((resolve) => {
        if (child.exitCode !== null) {
          resolve()
          return
        }
        child.once('exit', () => resolve())
        child.kill('SIGTERM')
      }),
  }
}

describe('HTTP server Content-Length preservation (Bun.serve)', () => {
  let baseUrl = ''
  let closeServer: (() => Promise<void>) | undefined

  beforeAll(async () => {
    const started = await startBunTestServer()
    baseUrl = started.baseUrl
    closeServer = started.close
  })

  afterAll(async () => {
    if (closeServer) {
      await closeServer()
    }
  })

  it('preserves Content-Length on streamed GET responses', async () => {
    const res = await fetch(`${baseUrl}/file`)
    expect(res.status).toBe(200)
    expect(res.headers.get('content-length')).toBe(String(PAYLOAD.length))
    expect(res.headers.has('x-flare-content-length')).toBe(false)
    expect(await res.text()).toBe(PAYLOAD.toString('utf8'))
  })

  it('preserves Content-Length on HEAD responses without sending a body', async () => {
    const res = await fetch(`${baseUrl}/file`, { method: 'HEAD' })
    expect(res.status).toBe(200)
    expect(res.headers.get('content-length')).toBe(String(PAYLOAD.length))
    expect(res.headers.has('x-flare-content-length')).toBe(false)
    expect(await res.text()).toBe('')
  })

  it('preserves Content-Length and Content-Range on 206 partial responses', async () => {
    const res = await fetch(`${baseUrl}/file`, {
      headers: { Range: 'bytes=4-9' },
    })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe(`bytes 4-9/${PAYLOAD.length}`)
    expect(res.headers.get('content-length')).toBe('6')
    expect(res.headers.has('x-flare-content-length')).toBe(false)
    expect(await res.text()).toBe('456789')
  })

  it('preserves Content-Length on HEAD range requests', async () => {
    const res = await fetch(`${baseUrl}/file`, {
      method: 'HEAD',
      headers: { Range: 'bytes=0-3' },
    })
    expect(res.status).toBe(206)
    expect(res.headers.get('content-range')).toBe(`bytes 0-3/${PAYLOAD.length}`)
    expect(res.headers.get('content-length')).toBe('4')
    expect(await res.text()).toBe('')
  })
})
