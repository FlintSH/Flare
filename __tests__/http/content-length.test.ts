import { createAdaptorServer } from '@hono/node-server'
import { Hono } from 'hono'
import type { AddressInfo } from 'node:net'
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

describe('Hono + @hono/node-server Content-Length preservation', () => {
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

  const server = createAdaptorServer({ fetch: app.fetch })
  let baseUrl = ''

  beforeAll(async () => {
    await new Promise<void>((resolve) => {
      server.listen(0, '127.0.0.1', () => resolve())
    })
    const { port } = server.address() as AddressInfo
    baseUrl = `http://127.0.0.1:${port}`
  })

  afterAll(async () => {
    await new Promise<void>((resolve) => server.close(() => resolve()))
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
