import { type Server, createServer } from 'node:http'
import type { AddressInfo } from 'node:net'
import { afterAll, beforeAll, describe, expect, it } from 'vitest'

import { TransportError, sendPinned } from '@/lib/integrations/transport'

describe('sendPinned', () => {
  let server: Server
  let url: URL
  beforeAll(async () => {
    server = createServer((request, response) => {
      response.end(request.url === '/big' ? 'x'.repeat(64) : 'hello')
    })
    await new Promise<void>((resolve) => server.listen(0, '127.0.0.1', resolve))
    url = new URL(
      `http://plugins.test:${(server.address() as AddressInfo).port}/`
    )
  })
  afterAll(() => new Promise((resolve) => server.close(resolve)))

  const send = (path: string, keepBody?: boolean) =>
    sendPinned({
      url: new URL(path, url),
      address: { address: '127.0.0.1', family: 4 },
      method: 'GET',
      headers: {},
      timeoutMs: 5000,
      maxResponseBytes: 32,
      ...(keepBody !== undefined && { keepBody }),
    })

  it('counts the body and drops it unless asked to keep it', async () => {
    const dropped = await send('/')
    expect(dropped).toMatchObject({ status: 200, bytes: 5 })
    expect(dropped.body).toBeUndefined()
    const kept = await send('/', true)
    expect(kept.body?.toString()).toBe('hello')
  })

  it('stops a body past its limit, kept or not', async () => {
    for (const keepBody of [false, true])
      await expect(send('/big', keepBody)).rejects.toBeInstanceOf(
        TransportError
      )
  })
})
