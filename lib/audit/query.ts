import type { Prisma } from '@prisma/client'
import { z } from 'zod'

import { isoDateTimeWithOffset } from '@/lib/utils/iso-datetime'

import type { Words } from './models'
import { AUDIT_OUTCOMES } from './types'

const filter = z.string().trim().max(200).optional()
export const auditQuerySchema = z
  .strictObject({
    q: filter,
    category: filter,
    action: filter,
    outcome: z.enum(AUDIT_OUTCOMES).optional(),
    actorId: filter,
    targetId: filter,
    requestId: filter,
    from: isoDateTimeWithOffset.optional(),
    to: isoDateTimeWithOffset.optional(),
    page: z.coerce.number().int().min(1).max(100000).default(1),
    limit: z.coerce.number().int().min(1).max(100).default(50),
  })
  .refine(
    (value) =>
      !value.from || !value.to || new Date(value.from) <= new Date(value.to),
    {
      message: 'From must be before or equal to To',
      path: ['from'],
    }
  )

/** The filters `GET /api/audit` accepts; it rejects any other query key. */
export type AuditQuery = z.infer<typeof auditQuerySchema>

const EXACT_FILTERS =
  'category action outcome actorId targetId requestId'.split(
    ' '
  ) as Words<'category action outcome actorId targetId requestId'>[]
const SEARCH_FIELDS = 'action actorName targetName targetId requestId'.split(
  ' '
)

export function auditWhere(filters: AuditQuery): Prisma.AuditEventWhereInput {
  const where: Prisma.AuditEventWhereInput = {}
  if (filters.q)
    where.OR = SEARCH_FIELDS.map((key) => ({
      [key]: { contains: filters.q, mode: 'insensitive' },
    }))
  for (const key of EXACT_FILTERS) if (filters[key]) where[key] = filters[key]
  if (filters.from || filters.to)
    where.createdAt = {
      gte: filters.from && new Date(filters.from),
      lte: filters.to && new Date(filters.to),
    }
  return where
}
