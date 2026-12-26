import { PrismaClient } from '@prisma/client'

import { withPrismaAudit } from '@/lib/audit/prisma'

import { withReconnect } from './reconnect'

export const prisma = withPrismaAudit(withReconnect(new PrismaClient()))
