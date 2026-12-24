import { PrismaClient } from '@prisma/client'

import { withPrismaAudit } from '@/lib/audit/prisma'

export const prisma = withPrismaAudit(new PrismaClient())
