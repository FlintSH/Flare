import type { ServerWebSocket } from 'bun'
import type { AddressInfo } from 'node:net'

import { auditSettled } from '@/lib/audit'
import { closePgPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { loggers } from '@/lib/logger'
import { runStartupTasks } from '@/lib/startup'

import { createApp } from './app'

const logger = loggers.startup

const IDLE_TIMEOUT_SECONDS = 120
const MAX_REQUEST_BODY_BYTES = Number.MAX_SAFE_INTEGER

function resolvePort(): number {
  const raw = process.env.PORT
  if (!raw) return 3000
  const parsed = Number.parseInt(raw, 10)
  return Number.isFinite(parsed) && parsed > 0 && parsed <= 65535
    ? parsed
    : 3000
}

function resolveHostname(): string {
  return process.env.HOSTNAME?.trim() || '0.0.0.0'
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

interface StoppableServer {
  stop(closeActiveConnections?: boolean): Promise<void>
}

async function startNodeFallbackServer(
  fetchHandler: (request: Request) => Response | Promise<Response>,
  port: number,
  hostname: string
): Promise<StoppableServer> {
  const [{ createServer }, { Readable }] = await Promise.all([
    import('node:http'),
    import('node:stream'),
  ])

  const httpServer = createServer(async (req, res) => {
    const abortController = new AbortController()
    let bodyStream: import('node:stream').Readable | null = null

    const onDisconnect = () => {
      if (!res.writableEnded) {
        abortController.abort()
        if (bodyStream && !bodyStream.destroyed) {
          bodyStream.destroy()
        }
      }
    }
    res.once('close', onDisconnect)

    try {
      const host = req.headers.host || `${hostname}:${port}`
      const url = `http://${host}${req.url ?? '/'}`
      const headers = new Headers()
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item)
        } else if (value !== undefined) {
          headers.set(key, value)
        }
      }

      const method = req.method ?? 'GET'
      const hasBody = method !== 'GET' && method !== 'HEAD'
      const requestInit: RequestInit & { duplex?: 'half' } = {
        method,
        headers,
        signal: abortController.signal,
        ...(hasBody
          ? {
              body: Readable.toWeb(req) as unknown as BodyInit,
              duplex: 'half',
            }
          : {}),
      }

      const response = await fetchHandler(new Request(url, requestInit))
      if (abortController.signal.aborted || res.destroyed) {
        void response.body?.cancel().catch(() => {})
        return
      }

      const setCookies = response.headers.getSetCookie?.() ?? []
      response.headers.forEach((value, key) => {
        if (key.toLowerCase() !== 'set-cookie') {
          res.setHeader(key, value)
        }
      })
      if (setCookies.length > 0) {
        res.setHeader('set-cookie', setCookies)
      }
      res.statusCode = response.status
      res.statusMessage = response.statusText

      if (method === 'HEAD' || !response.body) {
        void response.body?.cancel().catch(() => {})
        res.end()
        return
      }

      bodyStream = Readable.fromWeb(
        response.body as unknown as import('node:stream/web').ReadableStream<Uint8Array>
      )
      bodyStream.on('error', () => {
        if (!res.writableEnded) res.destroy()
      })
      bodyStream.pipe(res)
    } catch (error) {
      if (abortController.signal.aborted) return
      logger.error('Node fallback HTTP error', error as Error)
      if (!res.headersSent) {
        res.statusCode = 500
      }
      if (!res.writableEnded) {
        res.end('Internal Server Error')
      }
    } finally {
      if (res.writableEnded || res.destroyed) {
        res.off('close', onDisconnect)
      }
    }
  })

  await new Promise<void>((resolve, reject) => {
    httpServer.once('error', reject)
    httpServer.listen(port, hostname, () => {
      httpServer.off('error', reject)
      resolve()
    })
  })

  return {
    stop(closeActiveConnections = false) {
      return new Promise<void>((resolve) => {
        if (closeActiveConnections) {
          httpServer.closeAllConnections()
        }
        httpServer.close(() => resolve())
      })
    },
  }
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
  const port = resolvePort()
  const hostname = resolveHostname()
  const app = createApp()

  let server: StoppableServer
  let closeVite: (() => Promise<void>) | undefined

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

    const devServer = Bun.serve<ViteWsProxyData>({
      port,
      hostname,
      idleTimeout: IDLE_TIMEOUT_SECONDS,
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

        const pathname = new URL(request.url).pathname
        if (isViteAssetPath(pathname)) {
          return proxyViteHttpRequest(request, viteOrigin)
        }

        return app.fetch(request)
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

    server = devServer
    logger.info(
      `Flare dev server listening on http://${devServer.hostname}:${devServer.port}`
    )
  } else if (typeof Bun !== 'undefined') {
    const prodServer = Bun.serve({
      fetch: app.fetch,
      port,
      hostname,
      idleTimeout: IDLE_TIMEOUT_SECONDS,
      maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    })

    server = prodServer
    logger.info(
      `Flare server listening on http://${prodServer.hostname}:${prodServer.port}`
    )
  } else {
    // Transitional fallback when invoked under Node.js (e.g. default-branch
    // preview wrapper before main switches to Bun). Production runs on Bun.
    server = await startNodeFallbackServer(app.fetch, port, hostname)
    logger.info(
      `Flare server listening on http://${hostname}:${port} (Node fallback)`
    )
  }

  void runStartupTasks().catch((error) => {
    logger.error('Startup tasks failed', error as Error)
  })

  let shuttingDown = false
  const shutdown = async (signal: NodeJS.Signals) => {
    if (shuttingDown) return
    shuttingDown = true
    logger.info(`Received ${signal}, shutting down cleanly...`)

    const forceTimer = setTimeout(() => {
      logger.warn('Graceful shutdown timed out; forcing exit')
      void server.stop(true)
      process.exit(1)
    }, 10_000)
    forceTimer.unref()

    try {
      await server.stop(false)
      if (closeVite) {
        await closeVite()
      }
      await auditSettled()
      await closePgPool()
      await prisma.$disconnect()
      clearTimeout(forceTimer)
      process.exit(0)
    } catch (error) {
      logger.error('Error during graceful shutdown', error as Error)
      clearTimeout(forceTimer)
      process.exit(1)
    }
  }

  process.once('SIGTERM', () => void shutdown('SIGTERM'))
  process.once('SIGINT', () => void shutdown('SIGINT'))
}

void startServer().catch((error) => {
  logger.error('Failed to start Flare server', error as Error)
  process.exit(1)
})
