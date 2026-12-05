import {
  NodeNextRequest,
  NodeNextResponse,
} from 'next/dist/server/base-http/node'
import { patchSetHeaderWithCookieSupport } from 'next/dist/server/lib/patch-set-header'
import { sendResponse } from 'next/dist/server/send-response'

import {
  type IncomingMessage,
  type ServerResponse,
  createServer,
  request,
} from 'node:http'
import { type AddressInfo } from 'node:net'
import { afterEach, describe, expect, it, vi } from 'vitest'

import { DECLARED_LENGTH, keepContentLength } from '@/lib/http/content-length'
import { routes } from '@/lib/http/route'

vi.mock('@/lib/audit', async (importOriginal) => ({
  ...(await importOriginal<typeof import('@/lib/audit')>()),
  auditRequest: (
    _request: Request,
    _options: unknown,
    handle: () => Promise<Response>
  ) => handle(),
}))

const servers: ReturnType<typeof createServer>[] = []
afterEach(async () => {
  for (const server of servers.splice(0))
    await new Promise((done) => server.close(done))
})

/** What a client receives from a server that answers with `send`. */
async function served(
  send: (response: ServerResponse, request: IncomingMessage) => void,
  method = 'GET'
) {
  const server = createServer((request, response) => send(response, request))
  servers.push(server)
  await new Promise<void>((done) => server.listen(0, '127.0.0.1', done))
  const { port } = server.address() as AddressInfo
  return new Promise<{ headers: Record<string, unknown>; body: string }>(
    (resolve, reject) => {
      const call = request(
        { host: '127.0.0.1', port, method, agent: false },
        (response) => {
          const chunks: Buffer[] = []
          response.on('data', (chunk: Buffer) => chunks.push(chunk))
          response.on('end', () =>
            resolve({
              headers: response.headers,
              body: Buffer.concat(chunks).toString(),
            })
          )
        }
      )
      call.on('error', reject)
      call.end()
    }
  )
}

/** Send `answer` the way Next.js sends what a route handler returned. */
const sentByNext = (answer: () => Response, method = 'GET') =>
  served((response, request) => {
    const incoming = new NodeNextRequest(request)
    // Next.js binds setHeader like this as each request starts.
    patchSetHeaderWithCookieSupport(incoming, response)
    void sendResponse(incoming, new NodeNextResponse(response), answer())
  }, method)

const file = () =>
  new Response('hello', {
    headers: { 'Content-Length': '5', 'Content-Type': 'text/plain' },
  })

describe('a declared content length', () => {
  it('is copied from the length a handler set', () => {
    const response = keepContentLength(
      new Response('hello', { headers: { 'Content-Length': '5' } })
    )
    expect(response.headers.get(DECLARED_LENGTH)).toBe('5')
    expect(response.headers.get('content-length')).toBe('5')
  })

  it('is not invented for a response without one', () => {
    const response = keepContentLength(new Response('hello'))
    expect(response.headers.has(DECLARED_LENGTH)).toBe(false)
  })

  it('leaves a response with immutable headers as it is', () => {
    const response = Response.redirect('https://flare.test/elsewhere')
    expect(keepContentLength(response)).toBe(response)
  })

  it('is carried on every response a route gives', async () => {
    const handler = routes('/api/example', { failure: { message: 'Failed.' } })
    const response = await handler(
      async () =>
        new Response(new Uint8Array(12), {
          status: 206,
          headers: {
            'Content-Length': '12',
            'Content-Range': 'bytes 0-11/40',
          },
        })
    )(new Request('https://flare.test/api/example'))
    expect(response.headers.get(DECLARED_LENGTH)).toBe('12')
    const json = await handler(async () => ({ ok: true }))(
      new Request('https://flare.test/api/example')
    )
    expect(json.headers.has(DECLARED_LENGTH)).toBe(false)
  })

  it('reaches the client as Content-Length, the way Next.js 16.4.5 sets it', async () => {
    const { headers, body } = await served((response) => {
      response.setHeader('X-Flare-Content-Length', ['5'])
      response.setHeader('Content-Type', ['text/plain'])
      response.write('he')
      response.end('llo')
    })
    expect(headers['content-length']).toBe('5')
    expect(headers).not.toHaveProperty(DECLARED_LENGTH)
    expect(headers).not.toHaveProperty('transfer-encoding')
    expect(headers['content-type']).toBe('text/plain')
    expect(body).toBe('hello')
  })

  it('reaches the client as Content-Length from a plain string', async () => {
    const { headers } = await served((response) => {
      response.setHeader(DECLARED_LENGTH, '5')
      response.end('hello')
    })
    expect(headers['content-length']).toBe('5')
    expect(headers).not.toHaveProperty(DECLARED_LENGTH)
  })

  it('gives HEAD the size without a body', async () => {
    const { headers, body } = await served((response) => {
      response.setHeader(DECLARED_LENGTH, ['4096'])
      response.end()
    }, 'HEAD')
    expect(headers['content-length']).toBe('4096')
    expect(body).toBe('')
  })

  it('survives Next.js sending a route response', async () => {
    const { headers, body } = await sentByNext(() => keepContentLength(file()))
    expect(headers['content-length']).toBe('5')
    expect(headers).not.toHaveProperty(DECLARED_LENGTH)
    expect(headers).not.toHaveProperty('transfer-encoding')
    expect(headers['content-type']).toBe('text/plain')
    expect(body).toBe('hello')
  })

  it('survives Next.js answering HEAD', async () => {
    const { headers, body } = await sentByNext(
      () => keepContentLength(file()),
      'HEAD'
    )
    expect(headers['content-length']).toBe('5')
    expect(headers).not.toHaveProperty(DECLARED_LENGTH)
    expect(body).toBe('')
  })

  // When this fails, Next.js sends a handler's own length again:
  // delete lib/http/content-length.ts and what uses it.
  it('is still dropped by Next.js on its own', async () => {
    const { headers, body } = await sentByNext(file)
    expect(headers).not.toHaveProperty('content-length')
    expect(headers['transfer-encoding']).toBe('chunked')
    expect(body).toBe('hello')
  })

  it('leaves a response that declares nothing chunked', async () => {
    const { headers, body } = await served((response) => {
      response.write('he')
      response.end('llo')
    })
    expect(headers).not.toHaveProperty('content-length')
    expect(headers['transfer-encoding']).toBe('chunked')
    expect(body).toBe('hello')
  })
})
