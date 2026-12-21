import { getRequestListener, serve } from '@hono/node-server'
import { type Server, createServer } from 'node:http'

import { auditSettled } from '@/lib/audit'
import { closePgPool } from '@/lib/database/pg'
import { prisma } from '@/lib/database/prisma'
import { loggers } from '@/lib/logger'
import { runStartupTasks } from '@/lib/startup'

import { createApp } from './app'

const logger = loggers.startup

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

function isViteAssetRequest(url: string | undefined): boolean {
  if (!url) return false
  const pathname = url.split('?', 1)[0] ?? ''
  return VITE_DEV_PREFIXES.some((prefix) => pathname.startsWith(prefix))
}

async function startServer() {
  const port = resolvePort()
  const hostname = resolveHostname()
  const app = createApp()

  let httpServer: Server
  let closeVite: (() => Promise<void>) | undefined

  if (process.env.NODE_ENV === 'development') {
    const honoListener = getRequestListener(app.fetch)
    httpServer = createServer()

    const { createServer: createViteServer } = await import('vite')
    const vite = await createViteServer({
      server: {
        middlewareMode: true,
        hmr: { server: httpServer },
      },
      appType: 'custom',
    })
    closeVite = () => vite.close()

    httpServer.on('request', (req, res) => {
      if (isViteAssetRequest(req.url)) {
        vite.middlewares(req, res, () => {
          void honoListener(req, res)
        })
        return
      }
      void honoListener(req, res)
    })

    await new Promise<void>((resolve, reject) => {
      httpServer.once('error', reject)
      httpServer.listen(port, hostname, () => {
        httpServer.off('error', reject)
        resolve()
      })
    })
    logger.info(`Flare dev server listening on http://${hostname}:${port}`)
  } else {
    httpServer = serve(
      {
        fetch: app.fetch,
        port,
        hostname,
      },
      (info) => {
        logger.info(
          `Flare server listening on http://${info.address}:${info.port}`
        )
      }
    ) as Server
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
      process.exit(1)
    }, 10_000)
    forceTimer.unref()

    try {
      await new Promise<void>((resolve) => {
        httpServer.close(() => resolve())
      })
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
