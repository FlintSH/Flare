import type { Prisma } from '@prisma/client'
import { z } from 'zod'

import { literal } from '@/lib/database/like'
import { isoDateTimeWithOffset } from '@/lib/utils/iso-datetime'

import { AUDIT_OUTCOMES, AUDIT_VIA } from './types'

const filter = z.string().trim().max(200).optional()
export const auditQuerySchema = z
  .strictObject({
    q: filter,
    category: filter,
    action: filter,
    outcome: z.enum(AUDIT_OUTCOMES).optional(),
    via: z.enum(AUDIT_VIA).optional(),
    /** One AI agent, by the name of its connection or token. */
    agent: filter,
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

export function auditWhere(filters: AuditQuery): Prisma.AuditEventWhereInput {
  const search = filters.q && literal(filters.q)
  return {
    ...(search
      ? {
          OR: [
            'action',
            'actorName',
            'targetName',
            'targetId',
            'requestId',
          ].map((key) => ({
            [key]: { contains: search, mode: 'insensitive' },
          })),
        }
      : {}),
    ...(filters.category ? { category: filters.category } : {}),
    ...(filters.action ? { action: filters.action } : {}),
    ...(filters.outcome ? { outcome: filters.outcome } : {}),
    // An agent is named only in what came through MCP, which has an index.
    ...(filters.agent
      ? { via: 'mcp', details: { path: ['agent'], equals: filters.agent } }
      : filters.via
        ? { via: filters.via }
        : {}),
    ...(filters.actorId ? { actorId: filters.actorId } : {}),
    ...(filters.targetId ? { targetId: filters.targetId } : {}),
    ...(filters.requestId ? { requestId: filters.requestId } : {}),
    ...(filters.from || filters.to
      ? {
          createdAt: {
            ...(filters.from ? { gte: new Date(filters.from) } : {}),
            ...(filters.to ? { lte: new Date(filters.to) } : {}),
          },
        }
      : {}),
  }
}
