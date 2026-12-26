import { auditContext } from '@/lib/audit/context'
import { CORS_ENV, corsWarnings } from '@/lib/http/cors'
import { loggers } from '@/lib/logger'

import { sessionSecretWarnings } from './secrets'

const logger = loggers.startup

function warnAboutSessionSecret() {
  for (const warning of sessionSecretWarnings(process.env.NEXTAUTH_SECRET))
    logger.warn(warning)
}

function warnAboutCorsOrigins() {
  for (const warning of corsWarnings(process.env[CORS_ENV]))
    logger.warn(warning)
}

/**
 * Starts each task on its own, so one that throws can't keep the others from
 * starting. Workers are loaded dynamically so heavy optional SDKs (S3,
 * WebAuthn, nodemailer, archiver) do not delay HTTP server listen startup.
 * Workers are process-wide singletons: a second call starts none twice.
 */
export async function runStartupTasks() {
  const startTime = Date.now()

  const tasks: [name: string, start: () => unknown][] = [
    ['session secret check', warnAboutSessionSecret],
    ['CORS origin check', warnAboutCorsOrigins],
    [
      'security cleanup',
      async () =>
        (
          await import('@/lib/auth/security/worker')
        ).startSecurityCleanupWorker(),
    ],
    [
      'audit retention',
      async () =>
        (await import('@/lib/audit/retention')).startAuditRetentionWorker(),
    ],
    [
      'storage deletion',
      async () =>
        (
          await import('@/lib/storage/deletion-worker')
        ).startStorageDeletionWorker(),
    ],
    [
      'unfinished uploads',
      async () =>
        (await import('@/lib/uploads/chunks')).startUploadCleanupWorker(),
    ],
    [
      'file expiry',
      async () =>
        (await import('@/lib/files/expiry-worker')).startFileExpiryWorker(),
    ],
    [
      'email delivery',
      async () => (await import('@/lib/email/worker')).startMailWorker(),
    ],
    [
      'webhook delivery',
      async () =>
        (await import('@/lib/integrations/worker')).startWebhookWorker(),
    ],
    [
      'due work check',
      async () => (await import('@/lib/runtime/due-work')).startDueWorkCheck(),
    ],
    [
      'OCR tag retries',
      async () => (await import('@/lib/tags/worker')).startOcrTagWorker(),
    ],
    [
      'search indexing',
      async () =>
        (await import('@/lib/search/visual/indexer')).startSearchIndexWorker(),
    ],
    [
      'transfer URL cleanup',
      async () =>
        (await import('@/lib/mcp/worker')).startTransferCleanupWorker(),
    ],
    [
      'data exports',
      async () =>
        (await import('@/lib/users/export-worker')).startDataExportWorker(),
    ],
    [
      'file passwords',
      async () => {
        const { hashFilePasswords } = await import('./file-passwords')
        const { prisma } = await import('@/lib/database/prisma')
        // Not awaited: it reads the whole file table and may hash for a while.
        void auditContext
          .run({ prismaAuditDisabled: true }, () => hashFilePasswords(prisma))
          .catch((error) => logger.error('File password check failed', error))
      },
    ],
  ]

  let failed = false
  for (const [task, start] of tasks) {
    try {
      await start()
    } catch (error) {
      failed = true
      logger.error('Startup tasks failed', error, { task })
    }
  }
  if (!failed)
    logger.info('Startup tasks completed successfully', {
      duration: Date.now() - startTime,
    })
}
