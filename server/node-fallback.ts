import type { AddressInfo } from 'node:net'

import { loggers } from '@/lib/logger'

import { addSocketAddress } from './connections'

const logger = loggers.startup

export interface StoppableServer {
  stop(closeActiveConnections?: boolean): Promise<void>
}

/**
 * Serves `fetchHandler` with Node's HTTP server, for when Flare runs under
 * Node.js instead of Bun. Node's own time limits apply, as they did under
 * `next start`. Without `hostname` it listens on every IPv4 and IPv6 address.
 */
export async function startNodeFallbackServer(
  fetchHandler: (request: Request) => Response | Promise<Response>,
  port: number,
  hostname: string | null
): Promise<StoppableServer & { hostname: string; port: number }> {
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
      const host = req.headers.host || `${hostname ?? 'localhost'}:${port}`
      const url = `http://${host}${req.url ?? '/'}`
      const headers = new Headers()
      for (const [key, value] of Object.entries(req.headers)) {
        if (Array.isArray(value)) {
          for (const item of value) headers.append(key, item)
        } else if (value !== undefined) {
          headers.set(key, value)
        }
      }
      addSocketAddress(headers, req.socket.remoteAddress)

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
    httpServer.listen(port, hostname ?? undefined, () => {
      httpServer.off('error', reject)
      resolve()
    })
  })

  const address = httpServer.address() as AddressInfo
  return {
    hostname: address.address,
    port: address.port,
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
