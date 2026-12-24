import { once } from 'node:events'
import { createServer } from 'node:http'
import { isIP } from 'node:net'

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

/** The paths Vite answers in development. Everything else is Flare's. */
const VITE_PATHS =
  '/(?:@vite/|@react-refresh|@fs/|@id/|node_modules/|client/|components/|hooks/|lib/|app/|types/)'

/** Starts Vite on Flare's port, in front of the Flare server on `flarePort`. */
async function startVite(flarePort: number) {
  const { createServer: createViteServer } = await import('vite')
  const front = createServer()
  const vite = await createViteServer({
    appType: 'custom',
    server: {
      // Vite's own server would end the process on SIGTERM before Flare has
      // shut down.
      middlewareMode: true,
      ws: { server: front },
      // Flare answers for its own hosts and CORS.
      allowedHosts: true,
      cors: false,
      proxy: {
        [`^(?!${VITE_PATHS})`]: {
          target: `http://127.0.0.1:${flarePort}`,
          xfwd: true,
        },
      },
    },
  })
  front.on('request', vite.middlewares)
  await once(front.listen(listenPort(), listenHost() ?? undefined), 'listening')
  return vite
}

async function startServer() {
  const port = listenPort()
  const app = createApp()
  const serve = (hostname: string, port: number) =>
    Bun.serve({
      fetch: createRequestHandler(app.fetch),
      port,
      hostname,
      idleTimeout: CONNECTION_LIMITS.idleSeconds,
      maxRequestBodySize: MAX_REQUEST_BODY_BYTES,
    })

  let server: StoppableServer
  let boundPort: number
  let vite: Awaited<ReturnType<typeof startVite>> | undefined

  if (process.env.NODE_ENV === 'development') {
    const flare = serve('127.0.0.1', 0)
    vite = await startVite(flare.port!)
    server = flare
    boundPort = announce('Flare dev server', {
      hostname: listenHost() ?? undefined,
      port,
    })
  } else if (typeof Bun !== 'undefined') {
    const prodServer = listen((hostname) => serve(hostname, port))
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
      // Development doesn't wait for them.
      await server.stop(vite !== undefined)
      await vite?.close()
      await auditSettled()
      await closePgPool()
      await prisma.$disconnect()
      // The stop can end once the last bytes are handed to the kernel.
      // Exiting then would lose what is still on its way when Flare is a
      // container's PID 1. The dev server has cut its connections instead.
      if (!vite) await finishDeliveries(boundPort)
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
