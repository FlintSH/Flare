import { PrismaClient } from '@prisma/client'

import { type AuditedClient, withPrismaAudit } from '@/lib/audit/prisma'

// Instrumentation, route handlers and pages are bundled with separate copies
// of this module. Each process keeps one client and one connection pool.
const clientKey = Symbol.for('flare.database.client')
const processState = globalThis as typeof globalThis & {
  [clientKey]?: AuditedClient
}

export const prisma = (processState[clientKey] ??= withPrismaAudit(
  new PrismaClient()
))
