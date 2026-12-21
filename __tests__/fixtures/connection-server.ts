/**
 * A small app behind Flare's own request handler and listen address, for
 * __tests__/server/connections.test.ts. Run with Bun; it takes the time
 * limits as JSON and prints its port once it listens.
 */
import {
  type ConnectionLimits,
  createRequestHandler,
  listen,
} from '@/server/connections'
import { Hono } from 'hono'

import { clientIp } from '@/lib/security/client-ip'

const limits = JSON.parse(process.argv[2] ?? '') as ConnectionLimits

const app = new Hono()
  .get('/ip', (c) => c.text(clientIp(c.req.raw.headers) ?? 'none'))
  .get('/wait/:ms', async (c) => {
    await Bun.sleep(Number(c.req.param('ms')))
    return c.text('done')
  })
  .post('/bytes', async (c) =>
    c.text(String((await c.req.raw.arrayBuffer()).byteLength))
  )
  .post('/stream', async (c) => {
    let size = 0
    const reader = c.req.raw.body?.getReader()
    for (let chunk = await reader?.read(); chunk && !chunk.done;) {
      size += chunk.value.byteLength
      chunk = await reader?.read()
    }
    return c.text(String(size))
  })

const server = listen((hostname) =>
  Bun.serve({
    fetch: createRequestHandler(app.fetch, limits),
    port: 0,
    hostname,
    idleTimeout: limits.idleSeconds,
  })
)
console.log(JSON.stringify({ port: server.port }))
