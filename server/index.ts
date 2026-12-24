import type { ServerWebSocket } from 'bun'
import { type AddressInfo, isIP } from 'node:net'

import { auditSettled } from '@/lib/audit'
import { closePgPool, openDirectPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import {
  listenHost,
  listenPort,
  recordListenPort,
} from '@/lib/http/listen-address'
import { loggers } from '@/lib/logger'
import { runStartupTasks } from '@/lib/startup'

import { createApp } from './app'
import { CONNECTION_LIMITS, createRequestHandler, listen } from './connections'
import { STALL_MS, untilDelivered } from './delivery'
import { type StoppableServer, startNodeFallbackServer } from './node-fallback'

const logger = loggers.startup

// next-auth's other name for the session secret, which 3.2.2 still signed in
// with. Everything else reads NEXTAUTH_SECRET.
if (process.env.AUTH_SECRET)
  process.env.NEXTAUTH_SECRET ||= process.env.AUTH_SECRET

const MAX_REQUEST_BODY_BYTES = Number.MAX_SAFE_INTEGER

// As under Next.js, a stray error is logged and Flare keeps serving.
process.on('uncaughtException', (error) => {
  logger.error('Uncaught exception', error)
})
process.on('unhandledRejection', (reason) => {
  logger.error('Unhandled promise rejection', reason)
})

/**
 * Records the port a server took, for the same-origin check, logs it and
 * returns it.
 */
function announce(
  label: string,
  listening: { hostname?: string; port?: number }
) {
  const port = listening.port ?? listenPort()
  const host = listening.hostname ?? 'localhost'
  recordListenPort(port)
  logger.info(
    `${label} listening on http://${isIP(host) === 6 ? `[${host}]` : host}:${port}`
  )
  return port
}

const connectionCount = (count: number) =>
  `${count} ${count === 1 ? 'connection' : 'connections'}`

/**
 * Waits until the clients on `port` have what Flare sent them; see
 * `untilDelivered`.
 */
async function finishDeliveries(port: number) {
  const { verdict, connections } = await untilDelivered(port, {
    onWaiting: (open) =>
      logger.info(`Waiting for ${connectionCount(open.length)} to finish`),
  })
  if (verdict !== 'stalled') return
  const unacknowledged = connections.reduce(
    (total, connection) => total + connection.unacknowledged,
    0
  )
  logger.warn(
    `Stopped waiting after ${STALL_MS / 1000} seconds without progress: ${connectionCount(connections.length)} still open, ${(unacknowledged / 1048576).toFixed(1)} MiB unacknowledged`
  )
}

const VITE_DEV_PREFIXES = [
  '/@vite/',
  '/@react-refresh',
  '/@fs/',
  '/@id/',
  '/node_modules/',
  '/client/',
  '/components/',
  '/hooks/',
  '/lib/',
  '/app/',
  '/types/',
] as const

interface ViteWsProxyData {
  targetUrl: string
  protocols: string[]
  upstream?: WebSocket
  pending: Array<string | Uint8Array<ArrayBuffer>>
}

function isViteAssetPath(pathname: string): boolean {
  return VITE_DEV_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

function sanitizeWsCloseCode(code: number | undefined): number | undefined {
  if (code === undefined) return undefined
  return code === 1000 || (code >= 3000 && code <= 4999) ? code : undefined
}

async function proxyViteHttpRequest(
  request: Request,
  viteOrigin: string
): Promise<Response> {
  const url = new URL(request.url)
  const target = new URL(`${url.pathname}${url.search}`, viteOrigin)
  const headers = new Headers(request.headers)
  headers.delete('host')
  headers.delete('accept-encoding')

  const init: RequestInit = {
    method: request.method,
    headers,
    redirect: 'manual',
    ...(request.method !== 'GET' && request.method !== 'HEAD'
      ? { body: request.body }
      : {}),
  }

  return fetch(target, init)
}

async function startServer() {
  const port = listenPort()
  const app = createApp()
  const { idleSeconds } = CONNECTION_LIMITS

  let server: StoppableServer
  let boundPort: number
  let closeVite: (() => Promise<void>) | undefined
  // The dev server keeps Vite's HMR WebSocket open for as long as a tab is,
  // and Bun's stop waits for WebSockets too, so it closes them at once.
  let closeActiveConnections = false

  if (process.env.NODE_ENV === 'development') {
    const existingSigtermListeners = new Set(process.listeners('SIGTERM'))
    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      server: {
        port: 0,
        host: '127.0.0.1',
        strictPort: false,
        hmr: { clientPort: port },
      },
      appType: 'custom',
    })
    await vite.listen()

    // Vite registers its own SIGTERM handler in non-middleware mode, which
    // would race with Flare's graceful shutdown (closing Vite, flushing audit
    // logs, and disconnecting DB pools). Let Flare own SIGTERM cleanup.
    for (const listener of process.listeners('SIGTERM')) {
      if (!existingSigtermListeners.has(listener)) {
        process.off('SIGTERM', listener as NodeJS.SignalsListener)
      }
    }

    const viteAddress = vite.httpServer?.address()
    if (!viteAddress || typeof viteAddress === 'string') {
      await vite.close()
      throw new Error('Failed to resolve internal Vite dev server port')
    }
    const vitePort = (viteAddress as AddressInfo).port
    const viteOrigin = `http://127.0.0.1:${vitePort}`
    closeVite = () => vite.close()

    const handleDevRequest = createRequestHandler((request, server) =>
      isViteAssetPath(new URL(request.url).pathname)
        ? proxyViteHttpRequest(request, viteOrigin)
        : app.fetch(request, server)
    )

    const devServer = listen((hostname) =>
      Bun.serve<ViteWsProxyData>({
        port,
        hostname,
        idleTimeout: idleSeconds,
        maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
        fetch(request, bunServer) {
          if (request.headers.get('upgrade')?.toLowerCase() === 'websocket') {
            const url = new URL(request.url)
            const protocolHeader = request.headers.get('sec-websocket-protocol')
            const protocols = protocolHeader
              ? protocolHeader
                  .split(',')
                  .map((p) => p.trim())
                  .filter(Boolean)
              : []
            const upgraded = bunServer.upgrade(request, {
              data: {
                targetUrl: `ws://127.0.0.1:${vitePort}${url.pathname}${url.search}`,
                protocols,
                pending: [],
              },
              headers: protocols[0]
                ? { 'Sec-WebSocket-Protocol': protocols[0] }
                : undefined,
            })
            if (upgraded) return undefined
            return new Response('WebSocket upgrade failed', { status: 400 })
          }

          return handleDevRequest(request, bunServer)
        },
        websocket: {
          open(ws: ServerWebSocket<ViteWsProxyData>) {
            const upstream =
              ws.data.protocols.length > 0
                ? new WebSocket(ws.data.targetUrl, ws.data.protocols)
                : new WebSocket(ws.data.targetUrl)
            upstream.binaryType = 'arraybuffer'
            ws.data.upstream = upstream

            upstream.addEventListener('open', () => {
              for (const queued of ws.data.pending) {
                upstream.send(queued)
              }
              ws.data.pending.length = 0
            })

            upstream.addEventListener('message', (event) => {
              if (ws.readyState !== 1) return
              const data = event.data
              if (typeof data === 'string') {
                ws.send(data)
              } else if (data instanceof ArrayBuffer) {
                ws.send(new Uint8Array(data))
              } else if (ArrayBuffer.isView(data)) {
                ws.send(
                  new Uint8Array(data.buffer, data.byteOffset, data.byteLength)
                )
              }
            })

            upstream.addEventListener('close', (event) => {
              if (ws.readyState === 1) {
                ws.close(sanitizeWsCloseCode(event.code), event.reason)
              }
            })

            upstream.addEventListener('error', () => {
              if (ws.readyState === 1) {
                ws.close(1011, 'Vite HMR proxy error')
              }
            })
          },
          message(
            ws: ServerWebSocket<ViteWsProxyData>,
            message: string | Buffer
          ) {
            let payload: string | Uint8Array<ArrayBuffer>
            if (typeof message === 'string') {
              payload = message
            } else {
              const copy = new Uint8Array(message.byteLength)
              copy.set(message)
              payload = copy
            }
            const upstream = ws.data.upstream
            if (upstream && upstream.readyState === WebSocket.OPEN) {
              upstream.send(payload)
            } else {
              ws.data.pending.push(payload)
            }
          },
          close(
            ws: ServerWebSocket<ViteWsProxyData>,
            code: number,
            reason: string
          ) {
            const upstream = ws.data.upstream
            ws.data.pending.length = 0
            if (
              upstream &&
              (upstream.readyState === WebSocket.OPEN ||
                upstream.readyState === WebSocket.CONNECTING)
            ) {
              upstream.close(sanitizeWsCloseCode(code), reason)
            }
          },
        },
      })
    )

    server = devServer
    closeActiveConnections = true
    boundPort = announce('Flare dev server', devServer)
  } else if (typeof Bun !== 'undefined') {
    const handleRequest = createRequestHandler(app.fetch)
    const prodServer = listen((hostname) =>
      Bun.serve({
        fetch: handleRequest,
        port,
        hostname,
        idleTimeout: idleSeconds,
        maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
      })
    )

    server = prodServer
    boundPort = announce('Flare server', prodServer)
  } else {
    // Transitional fallback when invoked under Node.js (e.g. default-branch
    // preview wrapper before main switches to Bun). Production runs on Bun.
    const fallback = await startNodeFallbackServer(
      app.fetch,
      port,
      listenHost()
    )
    server = fallback
    boundPort = announce('Flare server (Node fallback)', fallback)
  }

  void runStartupTasks().catch((error) => {
    logger.error('Startup tasks failed', error as Error)
  })
  openDirectPool()

  let shuttingDown = false
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) {
      logger.warn(`Received ${signal} again; exiting without waiting`)
      process.exit(1)
    }
    shuttingDown = true
    logger.info(`Received ${signal}, shutting down cleanly...`)

    try {
      // Stops taking connections, closes idle ones and, as `next start`
      // did, waits for every request in flight to finish, however long its
      // upload or download takes. A second signal ends the process at once.
      await server.stop(closeActiveConnections)
      if (closeVite) {
        await closeVite()
      }
      await auditSettled()
      await closePgPool()
      await prisma.$disconnect()
      // The stop can end once the last bytes are handed to the kernel.
      // Exiting then would lose what is still on its way when Flare is a
      // container's PID 1. The dev server has cut its connections instead.
      if (!closeActiveConnections) await finishDeliveries(boundPort)
      process.exit(0)
    } catch (error) {
      logger.error('Error during graceful shutdown', error as Error)
      process.exit(1)
    }
  }

  process.on('SIGTERM', () => void shutdown('SIGTERM'))
  process.on('SIGINT', () => void shutdown('SIGINT'))
}

void startServer().catch((error) => {
  logger.error('Failed to start Flare server', error as Error)
  process.exit(1)
})
